'use strict'

// La commande « Convertir en mesitemcell » du menu contextuel : voir itemCell.ts.

import * as vscode from 'vscode'
import { analyze } from './documentCache'
import { type DbEntry } from './idHover'
import { type ItemTables, type ItemTablesFor } from './idHoverProvider'
import { allRefs } from './idRefs'
import { regionAt } from './lexer'
import { blankRegions } from './scriptChecks'
import { type ItemCandidate, confidentChoice, rankCandidates, replacementFor } from './itemCell'

const COMMAND = 'rathena.convertToMesitemcell'
const OUTSIDE_TEXT = 'Sélectionner le nom de l\'objet dans le texte d\'un dialogue, entre guillemets.'

// Les objets que le script désigne, avec leur distance à la sélection.
function scriptCandidates (doc: vscode.TextDocument, tables: ItemTables, at: number): ItemCandidate[] {
  const analysis = analyze(doc)
  const text = doc.getText()
  const candidates: ItemCandidate[] = []
  for (const ref of allRefs(text, blankRegions(text, analysis.regions), analysis.regions)) {
    if (ref.kind !== 'item') continue
    const entry = tables.entryOf(ref)
    if (entry !== undefined) candidates.push({ entry, distance: Math.abs(ref.start - at) })
  }
  return candidates
}

function labelOf (entry: DbEntry): string {
  return entry.name !== '' ? entry.name : entry.aegis
}

interface EntryPick extends vscode.QuickPickItem { entry: DbEntry }

// Le choix du joueur : les objets du script d'abord, puis toute la table,
// filtrée d'avance par le texte sélectionné.
async function pickEntry (selected: string, nearby: DbEntry[], tables: ItemTables): Promise<DbEntry | undefined> {
  const toPick = (entry: DbEntry, description: string): EntryPick =>
    ({ label: labelOf(entry), description: `${entry.id} · ${entry.aegis}${description}`, entry })
  const seen = new Set(nearby.map(entry => entry.id))
  const items: Array<EntryPick | vscode.QuickPickItem> = []
  if (nearby.length > 0) {
    items.push({ label: 'Dans ce script', kind: vscode.QuickPickItemKind.Separator })
    items.push(...nearby.map(entry => toPick(entry, '')))
    items.push({ label: 'Tous les objets', kind: vscode.QuickPickItemKind.Separator })
  }
  for (const entry of tables.all) if (!seen.has(entry.id)) items.push(toPick(entry, ''))

  const quickPick = vscode.window.createQuickPick<EntryPick | vscode.QuickPickItem>()
  quickPick.items = items
  quickPick.value = selected
  quickPick.matchOnDescription = true
  quickPick.placeholder = `Quel objet est « ${selected} » ?`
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

async function convert (editor: vscode.TextEditor, tablesFor: ItemTablesFor): Promise<void> {
  const doc = editor.document
  const selection = editor.selection
  if (selection.isEmpty) return
  const start = doc.offsetAt(selection.start)
  const end = doc.offsetAt(selection.end)
  const string = regionAt(analyze(doc).regions.strings, start)
  if (string === undefined || end > string.end) {
    vscode.window.showWarningMessage(OUTSIDE_TEXT)
    return
  }
  const tables = await tablesFor(doc)
  if (tables === undefined) {
    vscode.window.showWarningMessage('Tables d\'objets introuvables : ouvrir le script depuis le dépôt du serveur (db/item_db.yml).')
    return
  }
  const selected = doc.getText(selection).trim()
  const ranked = rankCandidates(selected, scriptCandidates(doc, tables, start))
  // Pas d'objet sûr dans le script : un nom exact dans toute la table suffit,
  // s'il est seul à le porter. Sinon, le joueur choisit.
  const entry = confidentChoice(ranked)?.entry ??
    confidentChoice(rankCandidates(selected, [...tables.all].map(e => ({ entry: e, distance: 0 }))))?.entry ??
    await pickEntry(selected, ranked.map(candidate => candidate.entry), tables)
  if (entry === undefined) return

  // La constante se lit d'elle-même ; un nom qui n'en a pas passe par son numéro.
  const call = `mesitemcell(${tables.constantOf(entry) ?? entry.id})`
  const replacement = replacementFor(string, start, end, call)
  if (replacement === undefined) {
    vscode.window.showWarningMessage(OUTSIDE_TEXT)
    return
  }
  await editor.edit(builder => {
    builder.replace(new vscode.Range(doc.positionAt(replacement.start), doc.positionAt(replacement.end)), replacement.text)
  })
}

export function registerItemCell (context: vscode.ExtensionContext, tablesFor: ItemTablesFor): void {
  context.subscriptions.push(
    vscode.commands.registerTextEditorCommand(COMMAND, editor => { void convert(editor, tablesFor) })
  )
}
