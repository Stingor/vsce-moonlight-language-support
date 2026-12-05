'use strict'

import * as assert from 'assert'
import { type DbEntry } from '../idHover'
import { NameMatch, confidentChoice, nameMatch, rankCandidates, replacementFor } from '../itemCell'
import { scanRegions } from '../lexer'

const item = (id: number, aegis: string, name: string): DbEntry => ({ id, aegis, name })
const JELLOPY = item(909, 'Jellopy', 'Jellopy')
const RED_POTION = item(501, 'Red_Potion', 'Red Potion')
const POTION_BOX = item(12345, 'Potion_Box', 'Potion Box')
const APPLE = item(512, 'Apple', 'Apple')

describe('nameMatch', () => {
  it('compare sans casse, accents ni ponctuation', () => {
    assert.equal(nameMatch('red potion', 'Red Potion'), NameMatch.Exact)
    assert.equal(nameMatch('Épée', 'Epee'), NameMatch.Exact)
    assert.equal(nameMatch('Red-Potion', 'Red Potion'), NameMatch.Exact)
  })

  it('reconnaît un pluriel', () => {
    assert.equal(nameMatch('Jellopies', 'Jellopy'), NameMatch.Plural)
    assert.equal(nameMatch('Apples', 'Apple'), NameMatch.Plural)
    assert.equal(nameMatch('Red Potions', 'Red Potion'), NameMatch.Plural)
  })

  it('accepte un nom contenu, mot entier et assez long', () => {
    assert.equal(nameMatch('Potion', 'Red Potion'), NameMatch.Contained)
    assert.equal(nameMatch('Ore', 'Oridecon Ore'), NameMatch.None)
    assert.equal(nameMatch('Pot', 'Red Potion'), NameMatch.None)
  })
})

describe('rankCandidates et confidentChoice', () => {
  it('prend l\'objet du script dont le nom répond, le plus proche', () => {
    const ranked = rankCandidates('Jellopies', [
      { entry: APPLE, distance: 10 }, { entry: JELLOPY, distance: 300 }, { entry: JELLOPY, distance: 40 }
    ])
    assert.equal(ranked.length, 1)
    assert.equal(ranked[0].distance, 40)
    assert.equal(confidentChoice(ranked)?.entry, JELLOPY)
  })

  it('lit aussi le nom Aegis', () => {
    assert.equal(confidentChoice(rankCandidates('red potion', [{ entry: item(501, 'Red_Potion', ''), distance: 1 }]))?.entry.id, 501)
  })

  it('laisse choisir quand le nom ne fait que se contenir', () => {
    const ranked = rankCandidates('Potion', [{ entry: RED_POTION, distance: 5 }, { entry: POTION_BOX, distance: 9 }])
    assert.equal(ranked.length, 2)
    assert.equal(confidentChoice(ranked), undefined)
  })

  it('laisse choisir quand deux objets portent le même nom', () => {
    const twin = item(11501, 'Red_Potion_', 'Red Potion')
    assert.equal(confidentChoice(rankCandidates('Red Potion', [{ entry: RED_POTION, distance: 0 }, { entry: twin, distance: 0 }])), undefined)
  })
})

describe('replacementFor', () => {
  const apply = (text: string, selected: string): string | undefined => {
    const start = text.indexOf(selected)
    const end = start + selected.length
    const string = scanRegions(text).strings.find(s => start >= s.start && start < s.end)
    if (string === undefined) return undefined
    const replacement = replacementFor(string, start, end, 'mesitemcell(Jellopy)')
    if (replacement === undefined) return undefined
    return text.slice(0, replacement.start) + replacement.text + text.slice(replacement.end)
  }

  it('coupe la chaîne autour de l\'appel', () => {
    assert.equal(apply('mes "Apporte 10 Jellopy, vite.";', 'Jellopy'),
      'mes "Apporte 10 " + mesitemcell(Jellopy) + ", vite.";')
  })

  it('retire la moitié vide au ras d\'un guillemet', () => {
    assert.equal(apply('mes "Jellopy ici";', 'Jellopy'), 'mes mesitemcell(Jellopy) + " ici";')
    assert.equal(apply('mes "Il faut Jellopy";', 'Jellopy'), 'mes "Il faut " + mesitemcell(Jellopy);')
    assert.equal(apply('mes "Jellopy";', 'Jellopy'), 'mes mesitemcell(Jellopy);')
  })

  it('remplace une chaîne entière sélectionnée avec ses guillemets', () => {
    assert.equal(apply('mes "Jellopy";', '"Jellopy"'), 'mes mesitemcell(Jellopy);')
  })

  it('refuse une sélection qui déborde de la chaîne', () => {
    assert.equal(apply('mes "Jellopy"; end;', 'Jellopy"; end'), undefined)
  })
})
