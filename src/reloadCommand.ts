'use strict'

// « RECHARGER CE SCRIPT / CETTE TABLE SUR LE SERVEUR » : les commandes, la
// connexion au canal d'administration, et les problèmes posés sur les lignes
// du fichier. Une table de `db/` passe d'abord par les gardes de dbReload.ts.
//
// ⚠ LA CONNEXION PART DE LÀ OÙ TOURNE L'EXTENSION. Sous Remote-SSH, c'est la
// machine du serveur : le canal se joint en local, et sa conf se lit dans
// l'espace de travail ouvert. Hors de là, il faut un hôte et un secret dans les
// réglages.

import * as net from 'net'
import * as path from 'path'
import * as vscode from 'vscode'
import { isRathena } from './documentCache'
import { exists, readText, serverRoot } from './serverFiles'
import {
  type AdminConf, type ChannelLine, type ReloadProblem, collectProblems, loadAdminConf, readChannelLine, reloadablePath
} from './serverReload'
import { changedLines, emptyValueLines, readTableReport, readYamlTable, reloadTargetOf, reloadableDbPath } from './dbReload'
import { type KindTableFor } from './idHoverProvider'
import { yamlRefs } from './yamlRefs'

const DB_YAML: vscode.DocumentFilter = { language: 'yaml', pattern: '**/db/**/*.yml' }

function isDbYaml (doc: vscode.TextDocument): boolean {
  return vscode.languages.match(DB_YAML, doc) > 0
}

const ADMIN_CONF = 'conf/admin.conf'
// Le pire cas : un gros fichier de quêtes rechargé pendant que le serveur sert.
const RELOAD_TIMEOUT_MS = 20000

const output = { channel: undefined as vscode.OutputChannel | undefined }

function log (line: string): void {
  output.channel ??= vscode.window.createOutputChannel('Moonlight — serveur')
  output.channel.appendLine(line)
}

// `conf/admin.conf` et ses imports, lus comme le serveur les lit.
async function adminConf (root: vscode.Uri): Promise<AdminConf> {
  return await loadAdminConf(ADMIN_CONF, async relative => {
    const uri = vscode.Uri.joinPath(root, relative)
    return await exists(uri) ? await readText(uri) : undefined
  })
}

interface Exchange {
  lines: ChannelLine[]
  final: ChannelLine
}

// Une conversation avec le canal : chaque ligne envoyée attend sa réponse,
// `OK …` ou `ERR …` ; ce qui arrive entre-temps est gardé.
async function converse (host: string, port: number, requests: string[]): Promise<Exchange[]> {
  return await new Promise((resolve, reject) => {
    const socket = net.createConnection({ host, port })
    const exchanges: Exchange[] = []
    let current: ChannelLine[] = []
    let buffer = ''
    let next = 0
    const timer = setTimeout(() => {
      socket.destroy()
      reject(new Error(`pas de réponse du serveur en ${RELOAD_TIMEOUT_MS / 1000} s`))
    }, RELOAD_TIMEOUT_MS)
    const send = (): void => {
      if (next >= requests.length) {
        clearTimeout(timer)
        socket.end('QUIT\n')
        resolve(exchanges)
        return
      }
      socket.write(requests[next++] + '\n')
    }
    socket.setEncoding('latin1')
    socket.on('connect', send)
    socket.on('data', (chunk: string) => {
      buffer += chunk
      let newline = buffer.indexOf('\n')
      while (newline !== -1) {
        const line = readChannelLine(buffer.slice(0, newline).replace(/\r$/, ''))
        buffer = buffer.slice(newline + 1)
        newline = buffer.indexOf('\n')
        if (line.kind === 'ok' || line.kind === 'err') {
          exchanges.push({ lines: current, final: line })
          current = []
          if (line.kind === 'err') {
            clearTimeout(timer)
            socket.destroy()
            resolve(exchanges)
            return
          }
          send()
        } else {
          current.push(line)
        }
      }
    })
    socket.on('error', error => {
      clearTimeout(timer)
      reject(error)
    })
  })
}

// LE SECRET DU CANAL, dans cet ordre : le réglage de la machine ; celui de la
// conf, s'il est en clair ; sinon le coffre de secrets de VSCode, rempli une
// fois par une saisie masquée. ⚠ JAMAIS EN CLAIR DANS UN FICHIER quand la conf
// le garde en MD5 : c'est précisément ce qu'elle protège.
async function channelSecret (conf: AdminConf, secrets: vscode.SecretStorage, key: string): Promise<string | undefined> {
  const configured = vscode.workspace.getConfiguration('rathena.reload').get<string>('secret', '')
  if (configured !== '') return configured
  if (!conf.secretIsMd5 && conf.secret !== '') return conf.secret
  const stored = await secrets.get(key)
  if (stored !== undefined && stored !== '') return stored
  return await vscode.window.showInputBox({
    title: 'Secret du canal d\'administration du map-server',
    prompt: 'La conf ne garde que son empreinte MD5. Il sera rangé dans le coffre de secrets de VSCode, une fois accepté.',
    password: true,
    ignoreFocusOut: true
  })
}

function toDiagnostics (doc: vscode.TextDocument, problems: ReloadProblem[], source: string): vscode.Diagnostic[] {
  return problems.map(problem => {
    const line = Math.min(Math.max((problem.line ?? 1) - 1, 0), Math.max(doc.lineCount - 1, 0))
    const range = doc.lineAt(line).range
    const diagnostic = new vscode.Diagnostic(range, problem.message,
      problem.severity === 'error' ? vscode.DiagnosticSeverity.Error : vscode.DiagnosticSeverity.Warning)
    diagnostic.source = source
    return diagnostic
  })
}

// CE QU'UN RECHARGEMENT ENVOIE, ET COMMENT IL LIT LA RÉPONSE.
interface ReloadJob {
  // Relatif à la racine du serveur : pour le journal et les messages.
  file: string
  request: string
  report: (lines: ChannelLine[]) => { problems: ReloadProblem[], failed: boolean, elsewhere: number }
}

// Prépare le rechargement d'un document, ou le refuse en le disant (undefined).
type Prepare = (doc: vscode.TextDocument, root: vscode.Uri, collection: vscode.DiagnosticCollection) => Promise<ReloadJob | undefined>

const prepareScript: Prepare = async (doc, root) => {
  const file = reloadablePath(path.posix.relative(root.path, doc.uri.path))
  if (file === undefined) {
    void vscode.window.showErrorMessage('Seuls les scripts de moon/ sont chargés par le serveur.')
    return undefined
  }
  return {
    file,
    request: `ATCMD reloadnpcfile ${file}`,
    report: lines => ({
      problems: collectProblems(lines, file),
      failed: lines.some(line => line.kind === 'said' && /could not be loaded/i.test(line.text)),
      elsewhere: 0
    })
  }
}

// Le texte de chaque document de table tel qu'à son ouverture, ou à son dernier
// rechargement réussi : un nom inconnu qui n'y était pas vient d'être écrit.
const tableBaselines = new Map<string, string>()

function rememberBaseline (doc: vscode.TextDocument): void {
  const key = doc.uri.toString()
  if (!tableBaselines.has(key)) tableBaselines.set(key, doc.getText())
}

// Les objets et monstres que les tables ne connaissent pas, par « genre:nom ».
async function unknownNames (doc: vscode.TextDocument, text: string, tableFor: KindTableFor): Promise<Set<string>> {
  const unknown = new Set<string>()
  for (const ref of yamlRefs(text)) {
    if (ref.kind !== 'item' && ref.kind !== 'mob') continue
    const table = await tableFor(doc, ref.kind)
    if (table === undefined) return new Set()
    if (table.entryOf(ref) === undefined) unknown.add(`${ref.kind}:${ref.aegis ?? ''}`)
  }
  return unknown
}

function prepareTable (tableFor: KindTableFor): Prepare {
  return async (doc, root, collection) => {
    const file = reloadableDbPath(path.posix.relative(root.path, doc.uri.path))
    if (file === undefined) {
      void vscode.window.showErrorMessage('Seules les tables YAML de db/ se rechargent.')
      return undefined
    }
    // 🔴 LE TEXTE DE L'ÉDITEUR, PAS CELUI DU DISQUE : c'est lui qui sera enregistré.
    const text = doc.getText()
    const reading = readYamlTable(text)
    if (!reading.ok) {
      collection.set(doc.uri, toDiagnostics(doc, reading.problems.map(problem => ({ severity: 'error', ...problem })), 'moonlight'))
      void vscode.window.showErrorMessage(`${file} n'est pas rechargé : ${reading.problems.length} problème(s), le serveur viderait la table.`, 'Voir les problèmes')
        .then(choice => { if (choice !== undefined) void vscode.commands.executeCommand('workbench.actions.view.problems') })
      return undefined
    }
    const target = reloadTargetOf(reading.type)
    if (target === undefined) {
      void vscode.window.showErrorMessage(`Aucune commande du serveur ne recharge une table ${reading.type}.`)
      return undefined
    }
    // Ce qui a été écrit depuis l'ouverture, et seulement cela : les tables
    // d'origine ont leurs clés vides et leurs noms absents, que le serveur tolère.
    const baseline = tableBaselines.get(doc.uri.toString()) ?? text
    const changed = changedLines(baseline, text)
    const empty = changed === undefined
      ? []
      : emptyValueLines(text).filter(line => line >= changed.first && line <= changed.last)
    const before = await unknownNames(doc, baseline, tableFor)
    const added = [...await unknownNames(doc, text, tableFor)].filter(name => !before.has(name))
    if (empty.length > 0 || added.length > 0) {
      const doubts: string[] = []
      if (empty.length > 0) doubts.push(`clé(s) sans valeur ligne(s) ${empty.join(', ')}`)
      if (added.length > 0) {
        doubts.push(`inconnu(s) des tables : ${added.map(name => name.replace(/^item:/, 'objet ').replace(/^mob:/, 'monstre ')).join(', ')}`)
      }
      const choice = await vscode.window.showWarningMessage(`${file} semble en cours d'écriture : ${doubts.join(' ; ')}.`,
        { modal: true, detail: 'Le serveur vide la table avant de la relire, et sautera ces entrées. Recharger quand même ?' }, 'Recharger')
      if (choice === undefined) return undefined
    }
    return {
      file,
      request: `RELOAD ${target}`,
      report: lines => readTableReport(lines, file)
    }
  }
}

async function reload (doc: vscode.TextDocument, collection: vscode.DiagnosticCollection,
  secrets: vscode.SecretStorage, prepare: Prepare): Promise<boolean> {
  // 🔴 UN DOSSIER NON FIABLE NE RECHARGE RIEN : il pourrait porter une fausse
  // conf, et faire parler le canal d'administration à sa place.
  if (!vscode.workspace.isTrusted) {
    void vscode.window.showErrorMessage('Rechargement refusé : cet espace de travail n\'est pas marqué comme fiable.')
    return false
  }
  const settings = vscode.workspace.getConfiguration('rathena.reload')
  const root = await serverRoot(doc.uri, ADMIN_CONF)
  if (root === undefined) {
    void vscode.window.showErrorMessage(`Aucun ${ADMIN_CONF} au-dessus de ce fichier : il n'appartient pas au serveur ouvert.`)
    return false
  }
  const conf = await adminConf(root)
  if (!conf.enabled || conf.port === 0) {
    void vscode.window.showErrorMessage('Le canal d\'administration du map-server est coupé (admin_enable, admin_port).')
    return false
  }
  const job = await prepare(doc, root, collection)
  if (job === undefined) return false
  const host = settings.get<string>('host', '127.0.0.1')
  const secretKey = secretKeyOf(host, conf.port)
  const secret = await channelSecret(conf, secrets, secretKey)
  if (secret === undefined || secret === '') return false
  // eslint-disable-next-line no-control-regex
  if (/[\x00-\x1f]/.test(secret)) {
    void vscode.window.showErrorMessage('Le secret ne peut pas porter de caractère de contrôle.')
    return false
  }
  if (doc.isDirty) await doc.save()

  log(`→ ${host}:${conf.port} ${job.request}`)
  let exchanges: Exchange[]
  try {
    exchanges = await converse(host, conf.port, [`AUTH ${secret}`, 'NAME VSCode', 'LOG on', job.request])
  } catch (error) {
    void vscode.window.showErrorMessage(`Canal d'administration injoignable : ${String(error)}`)
    return false
  }
  const last = exchanges[exchanges.length - 1]
  for (const exchange of exchanges) {
    for (const line of exchange.lines) log(`  ${line.kind === 'console' ? `[${line.level}] ` : ''}${line.text}`)
    log(`  ${exchange.final.kind.toUpperCase()} ${exchange.final.text}`)
  }
  // Le premier échange est l'authentification : refusée, un secret gardé est faux.
  const authenticated = exchanges.length > 0 && exchanges[0].final.kind === 'ok'
  if (!authenticated) {
    await secrets.delete(secretKey)
  } else if (vscode.workspace.getConfiguration('rathena.reload').get<string>('secret', '') === '' &&
    (conf.secretIsMd5 || conf.secret === '')) {
    await secrets.store(secretKey, secret)
  }
  if (exchanges.length < 4 || last.final.kind !== 'ok') {
    collection.delete(doc.uri)
    const refused = authenticated ? '' : ' Le secret gardé est oublié : il sera redemandé.'
    void vscode.window.showErrorMessage(`Le serveur a refusé : ${last?.final.text ?? 'connexion fermée'}.${refused}`)
    return false
  }
  const report = job.report(last.lines)
  const diagnostics = toDiagnostics(doc, report.problems, 'serveur')
  collection.set(doc.uri, diagnostics)
  const errors = diagnostics.filter(d => d.severity === vscode.DiagnosticSeverity.Error).length
  const warnings = diagnostics.length - errors
  const elsewhere = report.elsewhere > 0 ? ` ${report.elsewhere} autre(s) dans les fichiers relus avec lui : voir la sortie « Moonlight — serveur ».` : ''
  if (errors > 0 || report.failed) {
    void vscode.window.showErrorMessage(`${job.file} : ${errors} erreur(s), ${warnings} avertissement(s) au rechargement.${elsewhere}`, 'Voir les problèmes')
      .then(choice => { if (choice !== undefined) void vscode.commands.executeCommand('workbench.actions.view.problems') })
    return false
  }
  if (elsewhere !== '') void vscode.window.showWarningMessage(`${job.file} rechargé.${elsewhere}`)
  else void vscode.window.setStatusBarMessage(`$(check) ${job.file} rechargé${warnings > 0 ? `, ${warnings} avertissement(s)` : ''}`, 5000)
  return true
}

// Un secret par canal : l'hôte et le port le désignent.
function secretKeyOf (host: string, port: number): string {
  return `rathena.reload.secret:${host}:${port}`
}

export function registerReloadCommand (context: vscode.ExtensionContext, tableFor: KindTableFor): void {
  const collection = vscode.languages.createDiagnosticCollection('moonlight-serveur')
  const running = new Set<string>()
  const run = async (doc: vscode.TextDocument, prepare: Prepare): Promise<void> => {
    const key = doc.uri.toString()
    if (running.has(key)) return
    running.add(key)
    try {
      // Un rechargement réussi accepte les noms écrits jusque-là.
      if (await reload(doc, collection, context.secrets, prepare) && isDbYaml(doc)) tableBaselines.set(key, doc.getText())
    } finally {
      running.delete(key)
    }
  }
  const table = prepareTable(tableFor)
  vscode.workspace.textDocuments.filter(isDbYaml).forEach(rememberBaseline)
  context.subscriptions.push(
    collection,
    vscode.commands.registerTextEditorCommand('rathena.reloadNpcFile', editor => { void run(editor.document, prepareScript) }),
    vscode.commands.registerTextEditorCommand('rathena.reloadDbFile', editor => { void run(editor.document, table) }),
    vscode.commands.registerCommand('rathena.forgetReloadSecret', async () => {
      const host = vscode.workspace.getConfiguration('rathena.reload').get<string>('host', '127.0.0.1')
      const port = await vscode.window.showInputBox({ title: 'Port du canal à oublier', value: '7799' })
      if (port === undefined) return
      await context.secrets.delete(secretKeyOf(host, Number.parseInt(port, 10)))
      void vscode.window.setStatusBarMessage('$(check) Secret du canal oublié.', 5000)
    }),
    vscode.workspace.onDidOpenTextDocument(doc => { if (isDbYaml(doc)) rememberBaseline(doc) }),
    vscode.workspace.onDidCloseTextDocument(doc => { tableBaselines.delete(doc.uri.toString()) }),
    // Les problèmes d'une table portent sur des lignes qu'une frappe déplace.
    vscode.workspace.onDidChangeTextDocument(event => {
      if (isDbYaml(event.document) && event.contentChanges.length > 0) collection.delete(event.document.uri)
    }),
    vscode.workspace.onDidSaveTextDocument(doc => {
      if (isRathena(doc) && vscode.workspace.getConfiguration('rathena.reload').get<boolean>('onSave', false)) {
        void run(doc, prepareScript)
      }
    })
  )
}
