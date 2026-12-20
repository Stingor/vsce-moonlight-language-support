'use strict'

import * as assert from 'assert'
import { yamlRefAt, yamlRefs, yamlSlotAt } from '../yamlRefs'

const QUEST = [
  '  - Id: 11355',
  '    Title: Specimen Collection',
  '    Targets:',
  '      - Mob: FIREPIT',
  '        Count: 20',
  '    Items:',
  '      - Item: "BurningSkin"   # la peau',
  '        Count: 50',
  ''
].join('\r\n')

describe('yamlRefs', () => {
  it('lit les objets et les monstres d\'une quête, guillemets et commentaire ôtés', () => {
    const refs = yamlRefs(QUEST)
    assert.deepEqual(refs.map(ref => `${ref.kind}:${ref.aegis ?? ''}`), ['mob:FIREPIT', 'item:BurningSkin'])
    assert.equal(QUEST.slice(refs[1].start, refs[1].end), 'BurningSkin')
  })

  it('ne prend ni un nombre, ni un booléen, ni une clé étrangère', () => {
    const text = '    BaseASPD:\n      Book: 600\n    Requires:\n      - Item: true\n    Title: Red_Potion\n    Target: Enemy\n'
    assert.deepEqual(yamlRefs(text), [])
  })

  it('trouve la désignation sous le curseur, fin comprise', () => {
    const at = QUEST.indexOf('FIREPIT')
    assert.equal(yamlRefAt(QUEST, at + 3)?.aegis, 'FIREPIT')
    assert.equal(yamlRefAt(QUEST, at + 'FIREPIT'.length)?.aegis, 'FIREPIT')
    assert.equal(yamlRefAt(QUEST, QUEST.indexOf('Mob:')), undefined)
  })
})

describe('yamlSlotAt', () => {
  it('ouvre la place après la clé, même vide, jusqu\'au bout du mot', () => {
    assert.deepEqual(yamlSlotAt('      - Item: Burn', 18), { kind: 'item', start: 14, end: 18 })
    assert.deepEqual(yamlSlotAt('      - Mob: ', 13), { kind: 'mob', start: 13, end: 13 })
    assert.deepEqual(yamlSlotAt('      - Item: BurningSkin', 17), { kind: 'item', start: 14, end: 25 })
  })

  it('ne propose rien pour une quantité ou avant les deux-points', () => {
    assert.equal(yamlSlotAt('        Count: 5', 16), undefined)
    assert.equal(yamlSlotAt('      - Item', 12), undefined)
  })
})
