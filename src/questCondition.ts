'use strict'

// LA CONDITION D'UN `questinfo` : une expression de script écrite dans une
// chaîne. Sa lecture, sa phrase en français, et ce qu'elle dit des quêtes.
// Aucune dépendance à vscode.

export type Expression =
  | { kind: 'number', value: number, text: string }
  | { kind: 'string', text: string }
  | { kind: 'name', text: string }
  | { kind: 'call', name: string, args: Expression[] }
  | { kind: 'index', base: Expression, args: Expression[] }
  | { kind: 'unary', operator: string, operand: Expression }
  | { kind: 'binary', operator: string, left: Expression, right: Expression }
  | { kind: 'ternary', test: Expression, yes: Expression, no: Expression }

export interface ConditionError {
  // Décalage dans la condition.
  at: number
  message: string
}

export type ParsedCondition =
  | { ok: true, expression: Expression }
  | { ok: false, error: ConditionError }

interface Token { type: 'number' | 'string' | 'name' | 'symbol' | 'end', text: string, at: number }

// Une variable porte un préfixe de portée (`.@`, `$`, `'`…) et parfois un `$`
// final. Un nom peut commencer par un chiffre : c'est le cas d'objets.
const TOKEN = /\s*(?:((?!0[xX])\d+[A-Za-z_][A-Za-z0-9_]*|(?:\$@|\.@|##|[$@.#'])?[A-Za-z_][A-Za-z0-9_]*\$?)|(0[xX][0-9a-fA-F]+|\d+)|("(?:[^"\\]|\\.)*")|(\|\||&&|==|!=|<=|>=|<<|>>|~=|~!|[-+*/%<>!~&|^?:()[\],]))/y

const PRECEDENCE: Record<string, number> = {
  '||': 1,
  '&&': 2,
  '|': 3,
  '^': 4,
  '&': 5,
  '==': 6,
  '!=': 6,
  '~=': 6,
  '~!': 6,
  '<': 7,
  '<=': 7,
  '>': 7,
  '>=': 7,
  '<<': 8,
  '>>': 8,
  '+': 9,
  '-': 9,
  '*': 10,
  '/': 10,
  '%': 10
}

class ConditionFailure extends Error {
  constructor (readonly at: number, message: string) { super(message) }
}

function tokenize (source: string): Token[] {
  const tokens: Token[] = []
  let at = 0
  while (source.slice(at).trim() !== '') {
    TOKEN.lastIndex = at
    const match = TOKEN.exec(source)
    if (match === null) {
      const bad = at + source.slice(at).search(/\S/)
      throw new ConditionFailure(bad, source[bad] === '=' ? '« = » affecte au lieu de comparer : il faut « == »' : `« ${source[bad]} » inattendu`)
    }
    const text = match[1] ?? match[2] ?? match[3] ?? match[4]
    const type = match[1] !== undefined ? 'name' : match[2] !== undefined ? 'number' : match[3] !== undefined ? 'string' : 'symbol'
    tokens.push({ type, text, at: TOKEN.lastIndex - text.length })
    at = TOKEN.lastIndex
  }
  tokens.push({ type: 'end', text: '', at: source.trimEnd().length })
  return tokens
}

export function parseCondition (source: string): ParsedCondition {
  let position = 0
  let tokens: Token[]
  const peek = (): Token => tokens[position]
  const fail = (token: Token, expected: string): never => {
    throw new ConditionFailure(token.at, token.type === 'end' ? `la condition s'arrête trop tôt : ${expected}` : `« ${token.text} » inattendu : ${expected}`)
  }
  const take = (symbol: string): void => {
    if (peek().type !== 'symbol' || peek().text !== symbol) fail(peek(), `il faut « ${symbol} »`)
    position++
  }
  const listUntil = (close: string): Expression[] => {
    const args: Expression[] = []
    if (peek().text !== close) {
      args.push(ternary())
      while (peek().text === ',') { position++; args.push(ternary()) }
    }
    take(close)
    return args
  }
  const primary = (): Expression => {
    const token = peek()
    if (token.type === 'symbol') {
      if (['!', '-', '~'].includes(token.text)) {
        position++
        return { kind: 'unary', operator: token.text, operand: primary() }
      }
      if (token.text === '(') {
        position++
        const inside = ternary()
        take(')')
        return inside
      }
    }
    if (token.type === 'number') { position++; return { kind: 'number', value: Number(token.text), text: token.text } }
    if (token.type === 'string') { position++; return { kind: 'string', text: token.text } }
    if (token.type !== 'name') return fail(token, 'il faut une valeur')
    position++
    if (peek().text === '(' && peek().type === 'symbol') {
      position++
      return { kind: 'call', name: token.text, args: listUntil(')') }
    }
    const name: Expression = { kind: 'name', text: token.text }
    if (peek().text !== '[') return name
    position++
    return { kind: 'index', base: name, args: listUntil(']') }
  }
  const binary = (least: number): Expression => {
    let left = primary()
    for (;;) {
      const token = peek()
      const precedence = token.type === 'symbol' ? PRECEDENCE[token.text] : undefined
      if (precedence === undefined || precedence < least) return left
      position++
      left = { kind: 'binary', operator: token.text, left, right: binary(precedence + 1) }
    }
  }
  const ternary = (): Expression => {
    const test = binary(1)
    if (peek().text !== '?') return test
    position++
    const yes = ternary()
    take(':')
    return { kind: 'ternary', test, yes, no: ternary() }
  }
  try {
    tokens = tokenize(source)
    const expression = ternary()
    if (peek().type !== 'end') fail(peek(), 'il manque « && » ou « || » avant')
    return { ok: true, expression }
  } catch (error) {
    if (error instanceof ConditionFailure) return { ok: false, error: { at: error.at, message: error.message } }
    throw error
  }
}

// L'expression réécrite, toujours de la même façon : deux conditions égales à
// l'espacement près donnent le même texte.
export function writeExpression (node: Expression, outer = 0): string {
  switch (node.kind) {
    case 'number': return String(node.value)
    case 'string': return node.text
    case 'name': return node.text
    case 'call': return `${node.name}(${node.args.map(arg => writeExpression(arg)).join(',')})`
    case 'index': return `${writeExpression(node.base)}[${node.args.map(arg => writeExpression(arg)).join(',')}]`
    case 'unary': return `${node.operator}${writeExpression(node.operand, 11)}`
    case 'ternary': {
      const text = `${writeExpression(node.test, 1)} ? ${writeExpression(node.yes)} : ${writeExpression(node.no)}`
      return outer > 0 ? `(${text})` : text
    }
    case 'binary': {
      const precedence = PRECEDENCE[node.operator]
      const text = `${writeExpression(node.left, precedence)} ${node.operator} ${writeExpression(node.right, precedence + 1)}`
      return precedence < outer ? `(${text})` : text
    }
  }
}

// ── CE QU'UNE CONDITION DIT D'UNE QUÊTE ─────────────────────────────────────
//
// Tous les états qu'une quête peut avoir pour un joueur, et ce que chaque
// commande en répond (`quest_check`). ⚠ UN DÉLAI ÉCOULÉ N'EFFACE PAS LA QUÊTE :
// elle reste au journal, et `isbegin_quest` la dit toujours prise. Une quête
// sans délai répond comme si le sien était écoulé.
interface QuestState { begin: number, playtime: number, hunting: number }

const QUEST_STATES: QuestState[] = [
  { begin: 0, playtime: -1, hunting: -1 }, // absente du journal
  { begin: 1, playtime: 0, hunting: 0 },
  { begin: 1, playtime: 0, hunting: 2 },
  { begin: 1, playtime: 2, hunting: 1 },
  { begin: 1, playtime: 2, hunting: 2 },
  { begin: 2, playtime: 1, hunting: 0 },
  { begin: 2, playtime: 2, hunting: 0 }
]

const maskOf = (test: (state: QuestState) => boolean): number =>
  QUEST_STATES.reduce((mask, state, index) => test(state) ? mask | (1 << index) : mask, 0)

const ANY_STATE = maskOf(() => true)
export const ABSENT = maskOf(state => state.begin === 0)

function evaluate (node: Expression, quest: { id?: number }, state: QuestState): number | undefined {
  if (node.kind === 'number') return node.value
  if (node.kind === 'unary') {
    const value = evaluate(node.operand, quest, state)
    if (value === undefined) return undefined
    return node.operator === '!' ? Number(value === 0) : node.operator === '-' ? -value : undefined
  }
  if (node.kind === 'binary') {
    const left = evaluate(node.left, quest, state)
    const right = evaluate(node.right, quest, state)
    if (left === undefined || right === undefined) return undefined
    switch (node.operator) {
      case '&&': return Number(left !== 0 && right !== 0)
      case '||': return Number(left !== 0 || right !== 0)
      case '==': return Number(left === right)
      case '!=': return Number(left !== right)
      case '<': return Number(left < right)
      case '<=': return Number(left <= right)
      case '>': return Number(left > right)
      case '>=': return Number(left >= right)
      default: return undefined
    }
  }
  if (node.kind !== 'call' || node.args[0]?.kind !== 'number') return undefined
  const id = node.args[0].value
  if (quest.id !== undefined && quest.id !== id) return undefined
  const mode = node.args[1]
  let value: number
  if (node.name === 'isbegin_quest' && node.args.length === 1) value = state.begin
  else if (node.name === 'checkquest' && node.args.length === 2 && mode.kind === 'name' && mode.text === 'PLAYTIME') value = state.playtime
  else if (node.name === 'checkquest' && node.args.length === 2 && mode.kind === 'name' && mode.text === 'HUNTING') value = state.hunting
  else return undefined
  quest.id = id
  return value
}

// Les états d'UNE quête qui rendent `node` vrai ; rien si l'expression parle
// d'autre chose, ou de plusieurs quêtes.
export function questStates (node: Expression): { id: number, mask: number } | undefined {
  const quest: { id?: number } = {}
  let mask = 0
  for (let index = 0; index < QUEST_STATES.length; ++index) {
    const value = evaluate(node, quest, QUEST_STATES[index])
    if (value === undefined) return undefined
    if (value !== 0) mask |= 1 << index
  }
  return quest.id !== undefined ? { id: quest.id, mask } : undefined
}

// Une condition vue comme une suite de « et » : par quête, les états permis ;
// pour le reste, le texte de chaque terme.
export interface Requirements {
  quests: Map<number, number>
  others: Set<string>
}

export function requirementsOf (node: Expression, into: Requirements = { quests: new Map(), others: new Set() }): Requirements {
  const states = questStates(node)
  if (states !== undefined) {
    into.quests.set(states.id, (into.quests.get(states.id) ?? ANY_STATE) & states.mask)
  } else if (node.kind === 'binary' && node.operator === '&&') {
    requirementsOf(node.left, into)
    requirementsOf(node.right, into)
  } else {
    into.others.add(writeExpression(node))
  }
  return into
}

export function neverTrue (requirements: Requirements): number | undefined {
  for (const [id, mask] of requirements.quests) if (mask === 0) return id
  return undefined
}

// Chaque fois que `special` est vraie, `general` l'est aussi. ⚠ FAUX NE DIT
// RIEN : deux termes écrits autrement peuvent se valoir.
export function implies (special: Requirements, general: Requirements): boolean {
  for (const [id, mask] of general.quests) if (((special.quests.get(id) ?? ANY_STATE) & ~mask) !== 0) return false
  for (const other of general.others) if (!special.others.has(other)) return false
  return true
}

// ── LA PHRASE ───────────────────────────────────────────────────────────────

const STATE_PHRASES = new Map<number, string>([
  [ABSENT, 'pas prise'],
  [maskOf(state => state.begin === 1), 'en cours'],
  [maskOf(state => state.begin === 2), 'terminée'],
  [maskOf(state => state.begin > 0), 'prise ou terminée'],
  [maskOf(state => state.begin < 2), 'pas terminée'],
  [maskOf(state => state.begin !== 1), 'pas en cours'],
  [maskOf(state => state.hunting === 2), 'objectifs remplis'],
  [maskOf(state => state.hunting !== 2), 'objectifs pas remplis'],
  [maskOf(state => state.hunting === 1), 'délai écoulé avant les objectifs'],
  [maskOf(state => state.playtime === 2), 'délai écoulé'],
  [maskOf(state => state.playtime === 0), 'délai en cours'],
  [maskOf(state => state.playtime === 0 || state.playtime === 1), 'délai en cours'],
  [maskOf(state => state.playtime === -1 || state.playtime === 2), 'jamais prise, ou délai écoulé'],
  [0, 'jamais vrai']
])

export interface Names {
  quest: (id: number) => string | undefined
  // Un objet par son numéro, sa constante ou son nom Aegis.
  item: (written: string) => string | undefined
}

const COMPARISONS: Record<string, string> = { '==': '=', '!=': '≠', '>=': '≥', '<=': '≤', '>': '>', '<': '<' }
const FLIPPED: Record<string, string> = { '==': '==', '!=': '!=', '>=': '<=', '<=': '>=', '>': '<', '<': '>' }
const PARAMETERS: Record<string, string> = { baselevel: 'niveau', joblevel: 'niveau de métier', zeny: 'zénys' }

function itemPhrase (call: Expression, operator: string, count: number, names: Names): string | undefined {
  if (call.kind !== 'call' || call.name.toLowerCase() !== 'countitem' || call.args.length !== 1) return undefined
  const written = writeExpression(call.args[0]).replace(/"/g, '')
  const name = names.item(written) ?? written
  if (operator === '>') return `au moins ${count + 1} × ${name}`
  if (operator === '>=') return count <= 0 ? undefined : `au moins ${count} × ${name}`
  if ((operator === '==' && count === 0) || (operator === '<' && count === 1)) return `sans ${name}`
  if (operator === '<') return `moins de ${count} × ${name}`
  if (operator === '==') return `exactement ${count} × ${name}`
  return undefined
}

export function describeExpression (node: Expression, names: Names, nested = false): string {
  const states = questStates(node)
  const phrase = states !== undefined ? STATE_PHRASES.get(states.mask) : undefined
  if (states !== undefined && phrase !== undefined) return `« ${names.quest(states.id) ?? `quête ${states.id}`} » ${phrase}`
  if (node.kind === 'call') {
    if (node.name.toLowerCase() === 'countitem') return itemPhrase(node, '>=', 1, names) ?? writeExpression(node)
    if (node.name === 'callfunc' && node.args[0]?.kind === 'string') return writeExpression(node)
  }
  if (node.kind === 'unary' && node.operator === '!') {
    if (node.operand.kind === 'call' && node.operand.name.toLowerCase() === 'countitem') return itemPhrase(node.operand, '==', 0, names) ?? writeExpression(node)
    return `pas (${describeExpression(node.operand, names)})`
  }
  if (node.kind === 'binary') {
    if (node.operator === '&&' || node.operator === '||') {
      const both = node.operator === '&&'
      const text = [node.left, node.right].map(side => describeExpression(side, names, side.kind === 'binary' && side.operator !== node.operator))
        .join(both ? ', ' : ' ou ')
      return nested ? `(${text})` : text
    }
    if (COMPARISONS[node.operator] !== undefined) {
      const flip = node.left.kind === 'number'
      const [left, right] = flip ? [node.right, node.left] : [node.left, node.right]
      const operator = flip ? FLIPPED[node.operator] : node.operator
      if (right.kind === 'number') {
        const items = itemPhrase(left, operator, right.value, names)
        if (items !== undefined) return items
      }
      const parameter = left.kind === 'name' ? PARAMETERS[left.text.toLowerCase()] : undefined
      return `${parameter ?? writeExpression(left)} ${COMPARISONS[operator]} ${writeExpression(right)}`
    }
  }
  return writeExpression(node)
}
