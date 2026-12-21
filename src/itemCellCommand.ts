'use strict'

// Les commandes « Convertir en mesitemcell » et « Convertir en mesmoblink »
// du menu contextuel : voir itemCell.ts.

import * as vscode from 'vscode'
import { analyze } from './documentCache'
import { type DbEntry } from './idHover'
import { type KindTable, type KindTableFor, type NamedKind } from './idHoverProvider'
import { allRefs } from './idRefs'
import { colorWrapped, stripColorCodes } from './colorCodes'
import { contentOf, regionAt } from './lexer'
import { blankRegions } from './scriptChecks'
import { type ItemCandidate, confidentChoice, rankCandidates, replacementFor } from './itemCell'

interface Conversion {
  command: string
  kind: NamedKind
  // La fonction de moon/func.npc qui rend le nom cliquable.
  call: string
  noun: string
}

const CONVERSIONS: Conversion[] = [
  { command: 'rathena.convertToMesitemcell', kind: 'item', call: 'mesitemcell', noun: 'objet' },
  { command: 'rathena.convertToMesmoblink', kind: 'mob', call: 'mesmoblink', noun: 'monstre' }
]

const outsideText = (noun: string): string =>
  `Sélectionner le nom du ${noun} dans le texte d'un dialogue, entre guillemets.`

// Les entrées que le script désigne, avec leur distance à la sélection.
function scriptCandidates (doc: vscode.TextDocument, table: KindTable, at: number): ItemCandidate[] {
  const analysis = analyze(doc)
  const text = doc.getText()
  const candidates: ItemCandidate[] = []
  for (const ref of allRefs(text, blankRegions(text, analysis.regions), analysis.regions)) {
    const entry = table.entryOf(ref)
    if (entry !== undefined) candidates.push({ entry, distance: Math.abs(ref.start - at) })
  }
  return candidates
}

function labelOf (entry: DbEntry): string {
  return entry.name !== '' ? entry.name : entry.aegis
}

interface EntryPick extends vscode.QuickPickItem { entry: DbEntry }

// Le choix du joueur : les entrées du script d'abord, puis toute la table,
// filtrée d'avance par le texte sélectionné.
//
// Celles du script restent affichées quel que soit le filtre : le texte
// sélectionné peut ne ressembler en rien au nom que la table leur donne.
async function pickEntry (selected: string, noun: string, nearby: DbEntry[], table: KindTable): Promise<DbEntry | undefined> {
  const toPick = (entry: DbEntry, alwaysShow: boolean): EntryPick =>
    ({ label: labelOf(entry), description: `${entry.id} · ${entry.aegis}`, alwaysShow, entry })
  const seen = new Set(nearby.map(entry => entry.id))
  const items: Array<EntryPick | vscode.QuickPickItem> = []
  if (nearby.length > 0) {
    items.push({ label: 'Dans ce script', kind: vscode.QuickPickItemKind.Separator })
    items.push(...nearby.map(entry => toPick(entry, true)))
    items.push({ label: 'Toute la table', kind: vscode.QuickPickItemKind.Separator })
  }
  for (const entry of table.all) if (!seen.has(entry.id)) items.push(toPick(entry, false))

  const quickPick = vscode.window.createQuickPick<EntryPick | vscode.QuickPickItem>()
  quickPick.items = items
  quickPick.value = selected
  quickPick.matchOnDescription = true
  quickPick.placeholder = `Quel ${noun} est « ${selected} » ?`
  return await new Promise(resolve => {
    quickPick.onDidAccept(() => {
      const chosen = quickPick.selectedItems[0]
      resolve(chosen !== undefined && 'entry' in chosen ? chosen.entry : undefined)
      quickPick.hide()
    })
    quickPick.onDidHide(() => {
      resolve(undefined)
      quickPick.dispose()
    })
    quickPick.show()
  })
}

async function convert (editor: vscode.TextEditor, conversion: Conversion, tableFor: KindTableFor): Promise<void> {
  const doc = editor.document
  const selection = editor.selection
  if (selection.isEmpty) return
  const start = doc.offsetAt(selection.start)
  const end = doc.offsetAt(selection.end)
  const string = regionAt(analyze(doc).regions.strings, start)
  if (string === undefined || end > string.end) {
    vscode.window.showWarningMessage(outsideText(conversion.noun))
    return
  }
  const table = await tableFor(doc, conversion.kind)
  if (table === undefined) {
    vscode.window.showWarningMessage('Tables introuvables : ouvrir le script depuis le dépôt du serveur (db/item_db.yml, db/mob_db.yml).')
    return
  }
  const selected = stripColorCodes(doc.getText(selection)).trim()
  const ranked = rankCandidates(selected, scriptCandidates(doc, table, start))
  // Pas d'entrée sûre dans le script : un nom exact dans toute la table suffit,
  // s'il est seul à le porter. Sinon, le joueur choisit.
  const entry = confidentChoice(ranked, true)?.entry ??
    confidentChoice(rankCandidates(selected, table.all.map(e => ({ entry: e, distance: 0 }))))?.entry ??
    await pickEntry(selected, conversion.noun, ranked.map(candidate => candidate.entry), table)
  if (entry === undefined) return

  // La constante se lit d'elle-même ; un nom qui n'en a pas passe par son numéro.
  const call = `${conversion.call}(${table.constantOf(entry) ?? entry.id})`
  const wrapped = colorWrapped(doc.getText(), contentOf(string), start, end)
  const replacement = replacementFor(string, wrapped.start, wrapped.end, call)
  if (replacement === undefined) {
    vscode.window.showWarningMessage(outsideText(conversion.noun))
    return
  }
  await editor.edit(builder => {
    builder.replace(new vscode.Range(doc.positionAt(replacement.start), doc.positionAt(replacement.end)), replacement.text)
  })
}

export function registerItemCell (context: vscode.ExtensionContext, tableFor: KindTableFor): void {
  for (const conversion of CONVERSIONS) {
    context.subscriptions.push(
      vscode.commands.registerTextEditorCommand(conversion.command, editor => { void convert(editor, conversion, tableFor) })
    )
  }
}
