'use strict'

import * as assert from 'assert'
import { type DbEntry } from '../idHover'
import { NameMatch, chooseCandidate, confidentChoice, nameMatch, rankCandidates, replacementFor } from '../itemCell'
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

describe('chooseCandidate', () => {
  const SANDMAN = item(3069, 'FIRE_SAND_MAN', 'Fire Sandman')
  const FRILLDORA = item(3070, 'FIRE_FRILLDORA', 'Fire Frilldora')
  const BURNING_SKIN = item(6689, 'BurningSkin', 'Burning Bug Skin')
  const table = (selected: string, entries: DbEntry[]): ReturnType<typeof rankCandidates> =>
    rankCandidates(selected, entries.map(entry => ({ entry, distance: 0 })))

  it('préfère le nom exact de la table à un mot commun du script', () => {
    const inScript = rankCandidates('Fire Frilldoras', [{ entry: SANDMAN, distance: 40 }])
    assert.equal(chooseCandidate(inScript, table('Fire Frilldoras', [SANDMAN, FRILLDORA]))?.entry, FRILLDORA)
  })

  it('garde le mot commun du script quand la table n\'a rien d\'exact', () => {
    const inScript = rankCandidates('Burning Insect Shells', [{ entry: BURNING_SKIN, distance: 28 }])
    assert.equal(chooseCandidate(inScript, table('Burning Insect Shells', [BURNING_SKIN]))?.entry, BURNING_SKIN)
  })

  it('garde le nom exact du script', () => {
    const inScript = rankCandidates('Fire Sandmen', [{ entry: SANDMAN, distance: 40 }])
    assert.equal(chooseCandidate(inScript, table('Fire Sandmen', [SANDMAN, FRILLDORA]))?.entry, SANDMAN)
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

  it('reconnaît un nom composé qui ne partage qu\'un mot avec la table', () => {
    const skin = item(6689, 'BurningSkin', 'Burning Bug Skin')
    assert.equal(nameMatch('Burning Insect Shells', 'Burning Bug Skin'), NameMatch.SharedWord)
    assert.equal(nameMatch('Golden Insect Shells', 'Burning Bug Skin'), NameMatch.None)
    const ranked = rankCandidates('Burning Insect Shells', [{ entry: JELLOPY, distance: 2 }, { entry: skin, distance: 30 }])
    assert.equal(confidentChoice(ranked, true)?.entry, skin)
    // Dans toute la table, un mot commun ne désigne rien.
    assert.equal(confidentChoice(ranked), undefined)
  })

  it('préfère, à correspondance égale, le nom qui partage le plus de mots', () => {
    const ranked = rankCandidates('Burning Skin Shells', [
      { entry: item(1, 'Burning_Heart', 'Burning Heart'), distance: 1 },
      { entry: item(6689, 'BurningSkin', 'Burning Bug Skin'), distance: 50 }
    ])
    assert.equal(ranked[0].entry.id, 6689)
  })

  it('prend la plus proche quand l\'autre est dans un autre passage', () => {
    const skin = item(6689, 'BurningSkin', 'Burning Bug Skin')
    const feather = item(6691, 'BurningFeather', 'Burning Feather')
    const far = rankCandidates('Burning Insect Shells', [{ entry: skin, distance: 900 }, { entry: feather, distance: 25000 }])
    assert.equal(confidentChoice(far, true)?.entry, skin)
    const near = rankCandidates('Burning Insect Shells', [{ entry: skin, distance: 900 }, { entry: feather, distance: 1200 }])
    assert.equal(confidentChoice(near, true), undefined)
  })

  it('lit des mots soudés comme séparés', () => {
    assert.equal(nameMatch('Firebugs', 'Fire Bug'), NameMatch.Plural)
    assert.equal(nameMatch('Fire Bug', 'Firebug'), NameMatch.Exact)
  })

  it('lit le nom Aegis d\'un monstre en majuscules', () => {
    const firebug = item(1765, 'FIREBUG', 'Firebug')
    assert.equal(confidentChoice(rankCandidates('Firebugs', [{ entry: firebug, distance: 4 }]))?.entry, firebug)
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
