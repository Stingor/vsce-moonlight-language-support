'use strict'

import * as assert from 'assert'
import { allRefs } from '../idRefs'
import { scanRegions } from '../lexer'
import { parseScript } from '../npcSyntax'
import { type Names, describeExpression, parseCondition } from '../questCondition'
import {
  type QuestInfo, type TextEdit, addCondition, checkQuestInfos, describeQuestInfo, editArgument, exposeConditions,
  joinConditions, placeQuestInfo, questInfosOf, writeQuestInfo
} from '../questInfo'
import { blocksOf } from '../scriptChecks'

const names: Names = {
  quest: id => id === 7593 ? 'Demon God' : undefined,
  item: written => written === '501' || written === 'Red_Potion' ? 'Red Potion' : undefined
}

const npc = (...lines: string[]): string => ['prontera,1,1,1\tscript\tHiva\t53,{', ...lines, '}', ''].join('\n')

function read (text: string): QuestInfo[] {
  return questInfosOf(text, scanRegions(text), parseScript(text))
}

function check (text: string, timed: number[] = []): string[] {
  return checkQuestInfos(text, scanRegions(text), read(text), id => timed.includes(id)).map(problem => problem.message)
}

const apply = (text: string, edit: TextEdit): string => text.slice(0, edit.start) + edit.text + text.slice(edit.end)

function french (condition: string): string {
  const parsed = parseCondition(condition)
  return parsed.ok ? describeExpression(parsed.expression, names) : `${parsed.error.at} ${parsed.error.message}`
}

describe('la condition d\'une bulle', () => {
  it('dit l\'état d\'une quête', () => {
    assert.equal(french('!isbegin_quest(7593)'), '« Demon God » pas prise')
    assert.equal(french('isbegin_quest(7593) == 1'), '« Demon God » en cours')
    assert.equal(french('checkquest(7593,HUNTING) == 2'), '« Demon God » objectifs remplis')
    assert.equal(french('checkquest(1,PLAYTIME) == -1 || checkquest(1,PLAYTIME) == 2'), '« quête 1 » jamais prise, ou délai écoulé')
  })

  it('dit objets, niveau et variables', () => {
    assert.equal(french('BaseLevel >= 160 && ep4_3 > 0'), 'niveau ≥ 160, ep4_3 > 0')
    assert.equal(french('countitem(501) > 9 && countitem("Red_Potion") < 1'), 'au moins 10 × Red Potion, sans Red Potion')
    assert.equal(french('a == 1 && (b == 2 || c == 3)'), 'a = 1, (b = 2 ou c = 3)')
  })

  it('dit où elle ne se lit plus', () => {
    assert.match(french('BaseLevel = 160'), /^10 .*« == »/)
    assert.match(french('isbegin_quest(1) == 1 &&'), /^24 .*trop tôt/)
    assert.match(french('(a == 1'), /« \) »/)
    assert.match(french('a == 1 b == 2'), /&&/)
  })
})

describe('questInfosOf', () => {
  it('lit les deux écritures, avec ou sans parenthèses', () => {
    const text = npc('OnInit:', '\tquestinfo( QTYPE_QUEST2, QMARK_NONE, "isbegin_quest(7593) == 1" );', '\tquestinfo QTYPE_QUEST,QMARK_YELLOW;', '\tend;')
    assert.deepEqual(read(text).map(info => describeQuestInfo(text, info, names)),
      ['? Quête, sans marque : « Demon God » en cours', '! Quête, marque jaune : toujours'])
  })

  it('ne lit ni commentaire ni questinfo_refresh, et reconnaît une condition calculée', () => {
    const text = npc('OnInit:', '\t// questinfo( QTYPE_QUEST );', '\tquestinfo_refresh;', '\tquestinfo( QTYPE_QUEST, QMARK_NONE, (.@a$ + " && b == 1") );')
    assert.deepEqual(read(text).map(info => describeQuestInfo(text, info, names)), ['! Quête, sans marque : condition calculée'])
  })

  it('laisse voir quêtes et objets d\'une condition', () => {
    const text = npc('OnInit:', '\tquestinfo( QTYPE_QUEST, QMARK_NONE, "isbegin_quest(7593) == 1 && countitem(\\"Red_Potion\\") > 0 && countitem(501)" );')
    const exposed = exposeConditions(text, scanRegions(text), read(text))
    assert.equal(exposed.blank.length, text.length)
    const refs = allRefs(text, exposed.blank, exposed.regions)
    assert.deepEqual(refs.map(ref => [ref.kind, ref.id ?? ref.aegis, text.slice(ref.start, ref.end)]),
      [['quest', 7593, '7593'], ['item', 'Red_Potion', 'Red_Potion'], ['item', 501, '501']])
  })
})

describe('checkQuestInfos', () => {
  const bubble = (condition: string): string => `\tquestinfo( QTYPE_QUEST, QMARK_NONE, "${condition}" );`

  it('signale une condition illisible', () => {
    assert.match(check(npc('OnInit:', bubble('a = 1')))[0], /illisible/)
  })

  it('signale une bulle cachée par une précédente', () => {
    assert.match(check(npc('OnInit:', bubble('isbegin_quest(1) > 0'), bubble('isbegin_quest(1) == 1 && a > 2')))[0], /ligne 3/)
    assert.equal(check(npc('OnInit:', '\tquestinfo( QTYPE_QUEST );', bubble('a > 2'))).length, 1)
  })

  it('se tait quand la plus précise passe devant, ou que l\'ordre d\'exécution est incertain', () => {
    assert.deepEqual(check(npc('OnInit:', bubble('isbegin_quest(1) == 1 && a > 2'), bubble('isbegin_quest(1) > 0'))), [])
    assert.deepEqual(check(npc('OnInit:', '\tif ($x)', bubble('a > 2'), bubble('a > 2'))), [])
    assert.deepEqual(check(npc('OnInit:', '\tif ($x) {', bubble('a > 2'), '\t}', bubble('a > 2'))), [])
  })

  it('signale deux états contraires', () => {
    assert.match(check(npc('OnInit:', bubble('isbegin_quest(1) == 0 && checkquest(1,HUNTING) == 2')))[0], /contraires/)
  })

  it('signale un délai oublié, si le PNJ en tient compte et qu\'aucune bulle ne le fait', () => {
    const body = '\tif (checkquest(7598,PLAYTIME) == 2) end;'
    assert.match(check(npc(body, 'OnInit:', bubble('!isbegin_quest(7598)')), [7598])[0], /délai/)
    assert.deepEqual(check(npc(body, 'OnInit:', bubble('!isbegin_quest(7598)'))), [])
    assert.deepEqual(check(npc('OnInit:', bubble('!isbegin_quest(7598)')), [7598]), [])
    assert.deepEqual(check(npc(body, 'OnInit:', bubble('!isbegin_quest(7598)'), bubble('checkquest(7598,PLAYTIME) == 2')), [7598]), [])
  })
})

describe('écrire une bulle', () => {
  const place = (text: string, first = false): string => {
    const regions = scanRegions(text)
    const script = parseScript(text)
    const edit = placeQuestInfo(text, regions, script, blocksOf(text, script)[0], read(text), 'NEUVE;', first)
    return edit === undefined ? '' : apply(text, edit)
  }

  it('joint les conditions, un « ou » entre parenthèses', () => {
    assert.equal(joinConditions(['a == 1 || b == 1', 'c == 1']), '(a == 1 || b == 1) && c == 1')
    assert.equal(writeQuestInfo('QTYPE_QUEST', 'QMARK_NONE', 'countitem("X")'), 'questinfo( QTYPE_QUEST, QMARK_NONE, "countitem(\\"X\\")" );')
  })

  it('se pose avant ou après les bulles du PNJ, commentaire compris', () => {
    const text = npc('OnInit:', '\tquestinfo( A );\t// une', '\tquestinfo( B );\t// deux', '\tend;')
    assert.equal(place(text), text.replace('// deux', '// deux\n\tNEUVE;'))
    assert.equal(place(text, true), text.replace('\tquestinfo( A )', '\tNEUVE;\n\tquestinfo( A )'))
  })

  it('se pose sous un OnInit sans bulle', () => {
    assert.equal(place(npc('\tend;', 'OnInit:', '\tdisablenpc "x";', '\tend;')), npc('\tend;', 'OnInit:', '\tNEUVE;', '\tdisablenpc "x";', '\tend;'))
  })

  it('crée l\'OnInit, et ferme ce qui le précède', () => {
    assert.equal(place(npc('\tclose;')), npc('\tclose;', '', 'OnInit:', '\tNEUVE;', '\tend;'))
    assert.equal(place(npc('\tmes "}";')), npc('\tmes "}";', '\tend;', '', 'OnInit:', '\tNEUVE;', '\tend;'))
  })

  it('change ou complète une bulle', () => {
    const edited = (line: string, edit: (info: QuestInfo, text: string) => TextEdit): string => {
      const text = npc('OnInit:', line)
      return apply(text, edit(read(text)[0], text)).split('\n')[2]
    }
    assert.equal(edited('questinfo( A, B, "a || b" );', (info, text) => addCondition(text, info, 'c == 1')), 'questinfo( A, B, "(a || b) && c == 1" );')
    assert.equal(edited('questinfo( A, B, .@c$ );', (info, text) => addCondition(text, info, 'c')), 'questinfo( A, B, "(" + .@c$ + ") && c" );')
    assert.equal(edited('questinfo( A, B, "f(\\"x\\") > 0" );', (info, text) => addCondition(text, info, 'c')), 'questinfo( A, B, "f(\\"x\\") > 0 && c" );')
    assert.equal(edited('questinfo( A );', (info, text) => addCondition(text, info, 'c')), 'questinfo( A, QMARK_NONE, "c" );')
    assert.equal(edited('questinfo A,B,"c";', info => editArgument(info, 1, 'QMARK_GREEN')), 'questinfo A,QMARK_GREEN,"c";')
  })
})
