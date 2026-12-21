'use strict'

import * as assert from 'assert'
import { changedLines, emptyValueLines, readTableReport, readYamlTable, reloadTargetOf, reloadableDbPath } from '../dbReload'
import { type ChannelLine, MSG_ERROR, MSG_WARNING } from '../serverReload'

const FILE = 'db/pre-re/quest_db.yml'

const QUESTS = [
  'Header:',
  '  Type: QUEST_DB',
  '  Version: 3',
  '',
  'Body:',
  '  - Id: 1266',
  '    Title: Flaming Basin and Doom Prayers',
  '    Items:',
  '      - Item: PatrolLog',
  '        Count: 20',
  '    Drops:',
  '    - Mob: FIRE_SAND_MAN',
  '      Item: PatrolLog',
  '      Rate: 2000'
]

function console (level: number, text: string): ChannelLine {
  return { kind: 'console', level, text }
}

describe('readYamlTable', () => {
  it('lit le type d\'une table valide', () => {
    assert.deepEqual(readYamlTable(QUESTS.join('\n')), { ok: true, type: 'QUEST_DB' })
  })

  it('refuse un YAML illisible, à sa ligne', () => {
    const broken = [...QUESTS]
    broken[9] = '       Count: 20'
    const reading = readYamlTable(broken.join('\n'))
    assert.equal(reading.ok, false)
    if (!reading.ok) assert.equal(reading.problems[0].line, 10)
  })

  it('tolère une clé répétée, comme le serveur', () => {
    const twice = [...QUESTS]
    twice.splice(7, 0, '    Title: Doublon')
    assert.equal(readYamlTable(twice.join('\n')).ok, true)
  })

  it('refuse une table sans en-tête', () => {
    assert.equal(readYamlTable(QUESTS.slice(4).join('\n')).ok, false)
  })
})

describe('emptyValueLines', () => {
  it('accepte une clé suivie de ses enfants, ou d\'une liste à sa colonne', () => {
    assert.deepEqual(emptyValueLines(QUESTS.join('\n')), [])
    assert.deepEqual(emptyValueLines('Body:\n- Id: 1\n'), [])
  })

  it('saute commentaires et lignes vides avant les enfants', () => {
    assert.deepEqual(emptyValueLines('Items:\n\n  # le journal\n  - Item: PatrolLog\n'), [])
  })

  it('signale une clé vide suivie d\'une sœur ou de la fin du fichier', () => {
    assert.deepEqual(emptyValueLines('  - Id: 1\n    Title:\n    Items:\n'), [2, 3])
  })
})

describe('changedLines', () => {
  it('borne la zone retouchée', () => {
    const half = [...QUESTS]
    half[8] = '      - Item:'
    assert.deepEqual(changedLines(QUESTS.join('\n'), half.join('\n')), { first: 9, last: 9 })
  })

  it('couvre une insertion, et rien pour un simple retrait', () => {
    const added = [...QUESTS]
    added.splice(10, 0, '    Title:', '    Items:')
    assert.deepEqual(changedLines(QUESTS.join('\n'), added.join('\n')), { first: 11, last: 12 })
    assert.equal(changedLines(QUESTS.join('\n'), QUESTS.slice(0, 10).join('\n')), undefined)
    assert.equal(changedLines(QUESTS.join('\n'), QUESTS.join('\r\n')), undefined)
  })
})

describe('reloadTargetOf et reloadableDbPath', () => {
  it('relie chaque table à la commande qui la relit', () => {
    assert.equal(reloadTargetOf('QUEST_DB'), 'questdb')
    assert.equal(reloadTargetOf('ITEM_GROUP_DB'), 'itemdb')
    assert.equal(reloadTargetOf('MOB_DB'), 'mobdb')
    assert.equal(reloadTargetOf('CASTLE_DB'), undefined)
    assert.equal(reloadTargetOf('constructor'), undefined)
  })

  it('ne garde qu\'un .yml sous db/, sans détour ni caractère de contrôle', () => {
    assert.equal(reloadableDbPath('db\\pre-re\\quest_db.yml'), FILE)
    assert.equal(reloadableDbPath('conf/admin.conf'), undefined)
    assert.equal(reloadableDbPath('db/../conf/x.yml'), undefined)
    assert.equal(reloadableDbPath('db/a\n.yml'), undefined)
  })
})

describe('readTableReport', () => {
  it('pose une entrée refusée sur sa ligne, avec son message', () => {
    const report = readTableReport([
      console(MSG_ERROR, 'Unknown item name "PatrolLg".'),
      console(MSG_ERROR, `Occurred in file '${FILE}' on line 360 and column 7.`)
    ], FILE)
    assert.deepEqual(report, {
      problems: [{ severity: 'error', line: 360, message: 'Unknown item name "PatrolLg".' }],
      failed: false,
      elsewhere: 0
    })
  })

  it('compte à part les fichiers relus avec lui', () => {
    const report = readTableReport([
      console(MSG_WARNING, 'Unknown monster.'),
      console(MSG_ERROR, 'Occurred in file \'db/import/quest_db.yml\' on line 3 and column 1.')
    ], FILE)
    assert.equal(report.problems.length, 0)
    assert.equal(report.elsewhere, 1)
  })

  it('dit une table que le serveur n\'a pas pu lire', () => {
    const report = readTableReport([
      console(MSG_ERROR, `Failed to load QUEST_DB database file from '\x1b[1;37m${FILE}\x1b[0m'.`),
      console(MSG_ERROR, 'There is likely a syntax error in the file.'),
      console(MSG_ERROR, 'Error message: line 12: could not find ":"')
    ], FILE)
    assert.equal(report.failed, true)
    assert.equal(report.problems[0].line, 12)
  })
})
