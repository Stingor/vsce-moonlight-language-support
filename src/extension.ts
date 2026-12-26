'use strict'

import * as vscode from 'vscode'
import { analyze, registerDocumentCache } from './documentCache'
import { registerColorDecorations } from './colorDecorations'
import { registerDiagnostics } from './diagnostics'
import { registerEncodingGuard } from './encoding'
import { registerNavigation } from './navigation'
import { registerReloadCommand } from './reloadCommand'
import { registerIdHover } from './idHoverProvider'
import { registerItemCell } from './itemCellCommand'
import { registerQuestInfo } from './questInfoCommand'
import { registerAssist } from './assist'
import { registerSpokenLineHandler } from './uriHandler'

const DEFAULT_WRAP_HEX = 'ff0000'
const RESET_CODE = '^000000'

function wrapWithColorCodes (editor: vscode.TextEditor): void {
  editor.edit(editBuilder => {
    for (const selection of editor.selections) {
      if (selection.isEmpty) continue
      const text = editor.document.getText(selection)
      editBuilder.replace(selection, `^${DEFAULT_WRAP_HEX}${text}${RESET_CODE}`)
    }
  })
}

// Les codes couleur des chaînes de la sélection ; sans sélection, ceux de la
// ligne du curseur.
function removeColorCodes (editor: vscode.TextEditor): void {
  const doc = editor.document
  const ranges = editor.selections.map(selection =>
    selection.isEmpty ? doc.lineAt(selection.active.line).range : selection)
  const codes = analyze(doc).colors.codes.filter(code => ranges.some(range =>
    doc.offsetAt(range.start) <= code.start && code.end <= doc.offsetAt(range.end)))
  if (codes.length === 0) return
  editor.edit(editBuilder => {
    for (const code of codes) editBuilder.delete(new vscode.Range(doc.positionAt(code.start), doc.positionAt(code.end)))
  })
}

export function activate (context: vscode.ExtensionContext): void {
  registerDocumentCache(context)
  registerEncodingGuard(context)
  registerDiagnostics(context)
  registerColorDecorations(context)
  const index = registerNavigation(context)
  const tableFor = registerIdHover(context)
  registerReloadCommand(context, tableFor)
  registerItemCell(context, tableFor)
  registerQuestInfo(context, tableFor)
  registerAssist(context, index)
  registerSpokenLineHandler(context)
  context.subscriptions.push(
    vscode.commands.registerTextEditorCommand('rathena.wrapWithColorCodes', wrapWithColorCodes),
    vscode.commands.registerTextEditorCommand('rathena.removeColorCodes', removeColorCodes)
  )
}

export function deactivate (): void {}
