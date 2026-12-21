'use strict'

import * as assert from 'assert'
import { analyzeColors, colorWrapped } from '../colorCodes'
import { contentOf, scanRegions } from '../lexer'

describe('colorWrapped', () => {
  // Le texte une fois la sélection élargie retirée, marquée par « @ ».
  const unwrap = (text: string, selected: string): string => {
    const start = text.indexOf(selected)
    const string = scanRegions(text).strings.find(s => start >= s.start && start < s.end)
    if (string === undefined) throw new Error('hors chaîne')
    const wrapped = colorWrapped(text, contentOf(string), start, start + selected.length)
    return text.slice(0, wrapped.start) + '@' + text.slice(wrapped.end)
  }

  it('prend les deux codes qui n\'entourent que le nom', () => {
    assert.equal(unwrap('mes "20 ^0000FFFire Sandmen^000000";', 'Fire Sandmen'), 'mes "20 @";')
    assert.equal(unwrap('mes "20 ^0000FFFire Sandmen^000000 ici";', 'Fire Sandmen'), 'mes "20 @ ici";')
  })

  it('prend le code d\'ouverture quand la couleur s\'arrête à la fin de la chaîne ou à un autre code', () => {
    assert.equal(unwrap('mes "20 ^0000FFFire Sandmen";', 'Fire Sandmen'), 'mes "20 @";')
    assert.equal(unwrap('mes "^0000FFFire^FF0000 ici";', 'Fire'), 'mes "@^FF0000 ici";')
  })

  it('laisse un code qui colore aussi le texte voisin', () => {
    assert.equal(unwrap('mes "^0000FF20 Fire Sandmen^000000";', 'Fire Sandmen'), 'mes "^0000FF20 @^000000";')
    assert.equal(unwrap('mes "^0000FFFire Sandmen ici";', 'Fire Sandmen'), 'mes "^0000FF@ ici";')
  })

  it('compte les codes déjà sélectionnés', () => {
    assert.equal(unwrap('mes "20 ^0000FFFire^000000 ici";', '^0000FFFire'), 'mes "20 @ ici";')
    assert.equal(unwrap('mes "20 ^0000FFFire^000000 ici";', 'Fire^000000'), 'mes "20 @ ici";')
  })
})

function analyze (text: string): ReturnType<typeof analyzeColors> {
  return analyzeColors(text, scanRegions(text).strings)
}

describe('analyzeColors', () => {
  it('colore jusqu\'au code de retour', () => {
    const text = 'mes "^FF0000rouge^000000 normal";'
    const { spans, codes } = analyze(text)
    assert.deepEqual(spans.map(s => [text.slice(s.start, s.end), s.hex]), [['rouge', 'ff0000']])
    assert.equal(codes.length, 2)
    assert.equal(codes[1].closesColor, true)
  })

  it('arrête une couleur à la fin de sa chaîne', () => {
    const text = 'mes "^0000ffbleu";\nset .@a, 1;\nmes "suite";'
    const { spans } = analyze(text)
    assert.deepEqual(spans.map(s => text.slice(s.start, s.end)), ['bleu'])
  })

  it('ignore un code hors chaîne', () => {
    assert.equal(analyze('.@a = .@b ^ 0x00ff00;').codes.length, 0)
  })

  it('signale un code tronqué, pas un code complet', () => {
    const text = 'mes "^e5555eVillage^00000.";'
    const { malformed, codes } = analyze(text)
    assert.deepEqual(malformed.map(m => text.slice(m.start, m.end)), ['^00000'])
    assert.equal(codes.length, 1)
  })

  it('ne signale ni un « ^ » sans chiffre, ni un mot, ni une expression', () => {
    assert.equal(analyze('mes "^_^";').malformed.length, 0)
    assert.equal(analyze('mes "^empty";').malformed.length, 0)
    assert.equal(analyze('preg_match("^aeiouy]", .@s$);').malformed.length, 0)
  })
})
