'use strict'

// LES BULLES DE QUÊTE DANS L'ÉDITEUR : la ligne en clair au-dessus de chaque
// `questinfo`, l'assistant « Bulle de quête… » et les fautes signalées. Voir
// questInfo.ts et questCondition.ts.

import * as vscode from 'vscode'
import { type DocumentAnalysis, analyze, isRathena } from './documentCache'
import { type DbEntry, type IdKind } from './idHover'
import { type KindTable, type KindTableFor } from './idHoverProvider'
import { allRefs } from './idRefs'
import { parseCondition, type Names } from './questCondition'
import {
  ICONS, MARKS, type QuestInfo, type TextEdit, addCondition, checkQuestInfos, describeQuestInfo, editArgument,
  escapeCondition, exposeConditions, joinConditions, placeQuestInfo, questInfosOf, writeQuestInfo
} from './questInfo'
import { type Block, blocksOf } from './scriptChecks'

const COMMAND = 'rathena.questInfo'
const UPDATE_DELAY_MS = 400

function infosOf (doc: vscode.TextDocument, analysis: DocumentAnalysis): QuestInfo[] {
  return questInfosOf(doc.getText(), analysis.regions, analysis.script())
}

async function namesFor (doc: vscode.TextDocument, tableFor: KindTableFor): Promise<Names> {
  const quests = await tableFor(doc, 'quest')
  const items = await tableFor(doc, 'item')
  const at = { start: 0, end: 0 }
  const nameOf = (entry: DbEntry | undefined): string | undefined => entry !== undefined && entry.name !== '' ? entry.name : undefined
  return {
    quest: id => nameOf(quests?.entryOf({ kind: 'quest', id, ...at })),
    item: written => nameOf(/^\d+$/.test(written)
      ? items?.entryOf({ kind: 'item', id: Number(written), ...at })
      : items?.entryOf({ kind: 'item', aegis: written, ...at }))
  }
}

// ── LES QUESTIONS ───────────────────────────────────────────────────────────

interface Choice<T> extends vscode.QuickPickItem { value: T }

async function ask<T> (title: string, choices: Array<Choice<T>>): Promise<T | undefined> {
  return (await vscode.window.showQuickPick(choices, { title, ignoreFocusOut: true }))?.value
}

// Une entrée de la table : celles que le PNJ cite d'abord, puis le reste du
// fichier, puis toutes.
async function askEntry (doc: vscode.TextDocument, block: Block, kind: IdKind, title: string, table: KindTable): Promise<DbEntry | undefined> {
  const analysis = analyze(doc)
  const text = doc.getText()
  const exposed = exposeConditions(text, analysis.regions, infosOf(doc, analysis))
  const here: DbEntry[] = []
  const elsewhere: DbEntry[] = []
  const seen = new Set<number>()
  const refs = allRefs(text, exposed.blank, exposed.regions).filter(ref => ref.kind === kind)
  const collect = (into: DbEntry[], inside: boolean): void => {
    for (const ref of refs) {
      if ((ref.start >= block.start && ref.start < block.end) !== inside) continue
      const entry = table.entryOf(ref)
      if (entry === undefined || seen.has(entry.id)) continue
      seen.add(entry.id)
      into.push(entry)
    }
  }
  collect(here, true)
  collect(elsewhere, false)
  type Pick = vscode.QuickPickItem & { entry?: DbEntry }
  const picks: Pick[] = []
  const section = (label: string, entries: DbEntry[]): void => {
    if (entries.length === 0) return
    picks.push({ label, kind: vscode.QuickPickItemKind.Separator })
    for (const entry of entries) {
      picks.push({
        label: entry.name !== '' ? entry.name : entry.aegis !== '' ? entry.aegis : '(sans titre)',
        description: [entry.id, entry.aegis, entry.timeLimit !== undefined ? `délai ${entry.timeLimit}` : ''].filter(part => part !== '').join(' · '),
        entry
      })
    }
  }
  section('Dans ce PNJ', here)
  section('Dans ce fichier', elsewhere)
  section('Toute la table', table.all.filter(entry => !seen.has(entry.id)))
  return (await vscode.window.showQuickPick(picks, { title, matchOnDescription: true, ignoreFocusOut: true }))?.entry
}

type Situation = 'offer' | 'daily' | 'running' | 'hunted' | 'items' | 'done' | 'level' | 'free'

interface Asked { condition: string, icon: string }

const SITUATIONS: Array<Choice<Situation>> = [
  { label: 'Quête à proposer', description: 'pas encore prise', value: 'offer' },
  { label: 'Quête quotidienne disponible', description: 'la quête de délai : jamais prise, ou délai écoulé', value: 'daily' },
  { label: 'Quête en cours', description: 'prise, pas terminée', value: 'running' },
  { label: 'Objectifs remplis', description: 'chasse finie, à rendre', value: 'hunted' },
  { label: 'Objets à rendre', description: 'quête en cours, et les objets dans l\'inventaire', value: 'items' },
  { label: 'Quête terminée', description: 'pour proposer la suite', value: 'done' }
]
const EXTRA_CONDITIONS: Array<Choice<Situation>> = [
  { label: 'Niveau minimum', value: 'level' },
  { label: 'Condition libre', description: 'une variable, une classe…', value: 'free' }
]

async function askCondition (doc: vscode.TextDocument, block: Block, tableFor: KindTableFor, title: string, extra: boolean): Promise<Asked | undefined> {
  const situation = await ask(title, extra ? [...EXTRA_CONDITIONS, ...SITUATIONS] : [...SITUATIONS, ...EXTRA_CONDITIONS])
  if (situation === undefined) return undefined
  if (situation === 'level') {
    const level = await vscode.window.showInputBox({
      title: 'Niveau minimum',
      ignoreFocusOut: true,
      validateInput: value => /^\d+$/.test(value.trim()) ? undefined : 'Un nombre.'
    })
    return level === undefined ? undefined : { condition: `BaseLevel >= ${level.trim()}`, icon: 'QTYPE_QUEST' }
  }
  if (situation === 'free') {
    const free = await vscode.window.showInputBox({
      title: 'Condition libre',
      placeHolder: 'ep4_3_mockill > 0',
      ignoreFocusOut: true,
      validateInput: value => {
        const read = parseCondition(value)
        return read.ok ? undefined : `Condition illisible : ${read.error.message}.`
      }
    })
    return free === undefined ? undefined : { condition: free.trim(), icon: 'QTYPE_QUEST' }
  }
  const quests = await tableFor(doc, 'quest')
  if (quests === undefined) {
    void vscode.window.showWarningMessage('Tables introuvables : ouvrir le script depuis le dépôt du serveur (db/quest_db.yml).')
    return undefined
  }
  const quest = await askEntry(doc, block, 'quest', situation === 'daily' ? 'Quelle quête porte le délai ?' : 'Quelle quête ?', quests)
  if (quest === undefined) return undefined
  const id = quest.id
  switch (situation) {
    case 'offer': return { condition: `isbegin_quest(${id}) == 0`, icon: 'QTYPE_QUEST' }
    case 'daily': return { condition: `(checkquest(${id},PLAYTIME) == -1 || checkquest(${id},PLAYTIME) == 2)`, icon: 'QTYPE_DAILYQUEST' }
    case 'running': return { condition: `isbegin_quest(${id}) == 1`, icon: 'QTYPE_QUEST2' }
    case 'hunted': return { condition: `checkquest(${id},HUNTING) == 2`, icon: 'QTYPE_QUEST2' }
    case 'done': return { condition: `isbegin_quest(${id}) == 2`, icon: 'QTYPE_QUEST' }
    case 'items': {
      const items = await tableFor(doc, 'item')
      if (items === undefined) return undefined
      const item = await askEntry(doc, block, 'item', 'Quel objet ?', items)
      if (item === undefined) return undefined
      const count = await vscode.window.showInputBox({
        title: `Combien de ${item.name !== '' ? item.name : item.aegis} ?`,
        value: '1',
        ignoreFocusOut: true,
        validateInput: value => /^[1-9]\d*$/.test(value.trim()) ? undefined : 'Un nombre, à partir de 1.'
      })
      if (count === undefined) return undefined
      return { condition: `isbegin_quest(${id}) == 1 && countitem(${items.constantOf(item) ?? item.id}) >= ${count.trim()}`, icon: 'QTYPE_QUEST2' }
    }
  }
}

function iconChoices (first: string): Array<Choice<string>> {
  return [...ICONS].sort((a, b) => Number(b.constant === first) - Number(a.constant === first))
    .map(icon => ({ label: icon.label, description: icon.constant, value: icon.constant }))
}

const markChoices = (first: string): Array<Choice<string>> =>
  [...MARKS].sort((a, b) => Number(b.constant === first) - Number(a.constant === first))
    .map(mark => ({ label: mark.label[0].toUpperCase() + mark.label.slice(1), description: mark.constant, value: mark.constant }))

// ── L'ÉCRITURE ──────────────────────────────────────────────────────────────

// ⚠ LES QUESTIONS PRENNENT DU TEMPS : un texte changé entre-temps a déplacé
// les décalages, et l'édition tomberait à côté.
async function apply (editor: vscode.TextEditor, version: number, edit: TextEdit): Promise<void> {
  const doc = editor.document
  if (doc.version !== version) {
    void vscode.window.showWarningMessage('Le script a changé pendant les questions : rien n\'est écrit, recommencer.')
    return
  }
  const text = doc.eol === vscode.EndOfLine.CRLF ? edit.text.replace(/\r?\n/g, '\r\n') : edit.text
  await editor.edit(builder => { builder.replace(new vscode.Range(doc.positionAt(edit.start), doc.positionAt(edit.end)), text) })
  editor.revealRange(new vscode.Range(doc.positionAt(edit.start), doc.positionAt(edit.start)), vscode.TextEditorRevealType.InCenterIfOutsideViewport)
}

async function create (editor: vscode.TextEditor, block: Block, infos: QuestInfo[], tableFor: KindTableFor): Promise<void> {
  const doc = editor.document
  const version = doc.version
  const first = await askCondition(doc, block, tableFor, 'Bulle de quête : quand s\'affiche-t-elle ?', false)
  if (first === undefined) return
  const conditions = [first.condition]
  for (;;) {
    const more = await ask(`Bulle de quête : ${joinConditions(conditions)}`, [
      { label: '$(check) Écrire la bulle', value: false },
      { label: '$(add) Ajouter une condition', value: true }
    ])
    if (more === undefined) return
    if (!more) break
    const added = await askCondition(doc, block, tableFor, 'Et aussi…', true)
    if (added !== undefined) conditions.push(added.condition)
  }
  const icon = await ask('Quelle icône ?', iconChoices(first.icon))
  if (icon === undefined) return
  const mark = await ask('Quelle marque sur la mini-carte ?', markChoices('QMARK_NONE'))
  if (mark === undefined) return
  let before = false
  if (infos.some(info => info.block.header === block.header)) {
    const chosen = await ask('Ce PNJ a déjà des bulles : la première vraie l\'emporte', [
      { label: 'Après les autres', description: 'elle ne s\'affiche que si aucune autre ne l\'est', value: false },
      { label: 'Avant les autres', description: 'elle passe devant', value: true }
    ])
    if (chosen === undefined) return
    before = chosen
  }
  const analysis = analyze(doc)
  const script = analysis.script()
  let label = 'OnInit'
  const own = script.labels.filter(candidate => candidate.owner === block.header).map(candidate => candidate.name)
  if (!own.includes('OnInit') && !own.includes('OnInstanceInit') && script.labels.some(candidate => candidate.name === 'OnInstanceInit')) {
    const chosen = await ask('Ce PNJ n\'a pas d\'étiquette d\'initialisation', [
      { label: 'OnInstanceInit', description: 'un PNJ d\'instance', value: 'OnInstanceInit' },
      { label: 'OnInit', description: 'un PNJ ordinaire', value: 'OnInit' }
    ])
    if (chosen === undefined) return
    label = chosen
  }
  const edit = placeQuestInfo(doc.getText(), analysis.regions, script, block, infos, writeQuestInfo(icon, mark, joinConditions(conditions)), before, label)
  if (edit === undefined) {
    void vscode.window.showWarningMessage('Ce PNJ n\'a pas d\'accolade fermante : impossible d\'y poser une bulle.')
    return
  }
  await apply(editor, version, edit)
}

async function modify (editor: vscode.TextEditor, info: QuestInfo, infos: QuestInfo[], tableFor: KindTableFor): Promise<void> {
  const doc = editor.document
  const version = doc.version
  const text = doc.getText()
  const written = (index: number, otherwise: string): string =>
    info.args[index] !== undefined ? text.slice(info.args[index].start, info.args[index].end) : otherwise
  const action = await ask(describeQuestInfo(text, info, await namesFor(doc, tableFor)), [
    { label: '$(add) Ajouter une condition', value: 'add' },
    { label: '$(edit) Réécrire la condition', value: 'condition' },
    { label: '$(symbol-color) Changer l\'icône', description: written(0, ''), value: 'icon' },
    { label: '$(location) Changer la marque', description: written(1, 'QMARK_NONE'), value: 'mark' },
    { label: '$(comment) Poser une autre bulle sur ce PNJ', value: 'new' }
  ])
  if (action === 'icon') {
    const icon = await ask('Quelle icône ?', iconChoices(written(0, '')))
    if (icon !== undefined) await apply(editor, version, editArgument(info, 0, icon))
  } else if (action === 'mark') {
    const mark = await ask('Quelle marque sur la mini-carte ?', markChoices(written(1, 'QMARK_NONE')))
    if (mark !== undefined) await apply(editor, version, editArgument(info, 1, mark))
  } else if (action === 'add') {
    const added = await askCondition(doc, info.block, tableFor, 'Et aussi…', true)
    if (added !== undefined) await apply(editor, version, addCondition(text, info, added.condition))
  } else if (action === 'condition') {
    const fresh = await askCondition(doc, info.block, tableFor, 'Quand s\'affiche-t-elle ?', false)
    if (fresh !== undefined) await apply(editor, version, editArgument(info, 2, `"${escapeCondition(fresh.condition)}"`))
  } else if (action === 'new') {
    await create(editor, info.block, infos, tableFor)
  }
}

async function run (editor: vscode.TextEditor, tableFor: KindTableFor, offset?: number): Promise<void> {
  const doc = editor.document
  const analysis = analyze(doc)
  const infos = infosOf(doc, analysis)
  const at = offset ?? doc.offsetAt(editor.selection.active)
  const line = doc.positionAt(at).line
  const pointed = infos.find(info => offset !== undefined ? info.start === offset : doc.positionAt(info.start).line <= line && line <= doc.positionAt(info.end).line)
  if (pointed !== undefined && pointed.args[0].end > pointed.args[0].start) {
    await modify(editor, pointed, infos, tableFor)
    return
  }
  const script = analysis.script()
  const block = blocksOf(doc.getText(), script).find(candidate => at >= candidate.start && at < Math.max(candidate.end, at === doc.getText().length ? at + 1 : 0))
  if (block === undefined || script.headers[block.header].kind !== 'script') {
    void vscode.window.showWarningMessage('Placer le curseur dans un PNJ de type script pour lui poser une bulle.')
    return
  }
  await create(editor, block, infos, tableFor)
}

export function registerQuestInfo (context: vscode.ExtensionContext, tableFor: KindTableFor): void {
  const diagnostics = vscode.languages.createDiagnosticCollection('moonlight-bulles')
  const pending = new Map<string, NodeJS.Timeout>()

  const check = async (doc: vscode.TextDocument): Promise<void> => {
    if (!isRathena(doc) || !vscode.workspace.getConfiguration('rathena').get<boolean>('checkScripts', true)) {
      diagnostics.delete(doc.uri)
      return
    }
    const version = doc.version
    const quests = await tableFor(doc, 'quest')
    if (doc.version !== version || doc.isClosed) return
    const analysis = analyze(doc)
    const problems = checkQuestInfos(doc.getText(), analysis.regions, infosOf(doc, analysis),
      id => quests?.entryOf({ kind: 'quest', id, start: 0, end: 0 })?.timeLimit !== undefined)
    diagnostics.set(doc.uri, problems.map(problem => {
      const diagnostic = new vscode.Diagnostic(new vscode.Range(doc.positionAt(problem.start), doc.positionAt(problem.end)), problem.message,
        problem.severity === 'error' ? vscode.DiagnosticSeverity.Error : vscode.DiagnosticSeverity.Warning)
      diagnostic.source = 'moonlight'
      return diagnostic
    }))
  }
  const checkLater = (doc: vscode.TextDocument): void => {
    const key = doc.uri.toString()
    const timer = pending.get(key)
    if (timer !== undefined) clearTimeout(timer)
    pending.set(key, setTimeout(() => {
      pending.delete(key)
      void check(doc)
    }, UPDATE_DELAY_MS))
  }
  const recheckAll = (): void => { vscode.workspace.textDocuments.forEach(checkLater) }

  context.subscriptions.push(
    diagnostics,
    vscode.commands.registerCommand(COMMAND, async (uri?: vscode.Uri, offset?: number) => {
      const editor = vscode.window.activeTextEditor
      if (editor === undefined || !isRathena(editor.document)) return
      // Le menu contextuel passe aussi l'adresse du document, sans décalage.
      const pointed = typeof offset === 'number' && uri?.toString() === editor.document.uri.toString() ? offset : undefined
      await run(editor, tableFor, pointed)
    }),
    vscode.languages.registerCodeLensProvider({ language: 'rathena' }, {
      async provideCodeLenses (doc) {
        if (!vscode.workspace.getConfiguration('rathena').get<boolean>('questInfoLens', true)) return []
        const version = doc.version
        const names = await namesFor(doc, tableFor)
        if (doc.version !== version) return []
        const text = doc.getText()
        return infosOf(doc, analyze(doc)).map(info => {
          const position = doc.positionAt(info.start)
          return new vscode.CodeLens(new vscode.Range(position, position), {
            title: describeQuestInfo(text, info, names),
            tooltip: 'Modifier cette bulle de quête',
            command: COMMAND,
            arguments: [doc.uri, info.start]
          })
        })
      }
    }),
    vscode.workspace.onDidOpenTextDocument(checkLater),
    vscode.workspace.onDidChangeTextDocument(event => { checkLater(event.document) }),
    vscode.workspace.onDidCloseTextDocument(doc => { diagnostics.delete(doc.uri) }),
    vscode.workspace.onDidChangeConfiguration(event => { if (event.affectsConfiguration('rathena.checkScripts')) recheckAll() }),
    { dispose: () => { pending.forEach(timer => { clearTimeout(timer) }) } }
  )
  recheckAll()
}
