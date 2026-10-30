import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, rmSync, readFileSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { createPlaces } from './places.mjs'

function fixture(t) {
  const root = mkdtempSync(path.join(tmpdir(), 'aarvis-places-test-'))
  t.after(() => rmSync(root, { recursive: true, force: true }))
  return { root, places: createPlaces(root) }
}

test('places persist across restarts, update by name and can be forgotten', (t) => {
  const { root, places } = fixture(t)
  assert.deepEqual(places.list(), [])
  places.save('Work', 'Test office, Toronto')
  const restarted = createPlaces(root)
  assert.equal(restarted.list()[0].address, 'Test office, Toronto')
  restarted.save('my work', 'Updated office')
  assert.equal(places.list().length, 1)
  assert.equal(places.list()[0].address, 'Updated office')
  restarted.remove('work')
  assert.deepEqual(places.list(), [])
  assert.throws(() => places.remove('work'), /No saved place/)
})

test('only explicit save commands persist, never inferred locations', (t) => {
  const { places } = fixture(t)
  assert.equal(places.command('I work at a Toronto office'), null)
  assert.equal(places.command('My home is at a test address'), null)
  assert.deepEqual(places.list(), [])
  assert.equal(places.command('remember that I work at Test office, Toronto').placesChanged, true)
  assert.equal(places.command('Remember my home is at Test house, Brampton').placesChanged, true)
  assert.equal(places.command('Remember my work address is Test updated office').placesChanged, true)
  assert.equal(places.list().length, 2)
  assert.match(places.command('where do I work?').answer, /Test updated office/)
  assert.match(places.command("what's my work address?").answer, /Test updated office/)
  assert.match(places.command('where is my home?').answer, /Test house/)
  assert.equal(places.command('forget my work').placesChanged, true)
  assert.equal(places.list().length, 1)
})

test('invalid place names and addresses never overwrite data', (t) => {
  const { root, places } = fixture(t)
  places.save('work', 'Test office')
  const before = readFileSync(path.join(root, '.aarvis', 'places.json'), 'utf8')
  for (const [name, address] of [['', 'address'], ['x'.repeat(41), 'address'], ['work', ''], ['work', 'x'.repeat(241)], ['work', 'a\nb']]) {
    assert.throws(() => places.save(name, address))
  }
  assert.equal(readFileSync(path.join(root, '.aarvis', 'places.json'), 'utf8'), before)
})

test('invalid stored memory produces an explicit error and is not reset', (t) => {
  const { root, places } = fixture(t)
  places.save('home', 'Test house')
  const file = path.join(root, '.aarvis', 'places.json')
  writeFileSync(file, '{invalid')
  assert.throws(() => places.list(), /No memory was changed/)
  assert.throws(() => places.save('work', 'Test office'), /could not be read/)
  assert.equal(readFileSync(file, 'utf8'), '{invalid')
})

test('driving links resolve saved origin and destination without claiming an ETA', (t) => {
  const { places } = fixture(t)
  places.save('home', 'Test house, Brampton')
  places.save('work', 'Test office, Toronto')
  const result = places.directions('work', 'home')
  const url = new URL(result.mapsUrl)
  assert.equal(url.origin, 'https://www.google.com')
  assert.equal(url.searchParams.get('origin'), 'Test house, Brampton')
  assert.equal(url.searchParams.get('destination'), 'Test office, Toronto')
  assert.equal(url.searchParams.get('travelmode'), 'driving')
  assert.match(result.answer, /cannot calculate a travel time/)
  assert.doesNotMatch(result.answer, /\d+\s*(minutes|km)/)
})

test('routes use temporary GPS only when supplied; never default Toronto or saved home as origin', (t) => {
  const { root, places } = fixture(t)
  places.save('home', 'Test home')
  const route = places.directions('Niagara Falls', '', { latitude: 43.78, longitude: -79.42 })
  assert.equal(new URL(route.mapsUrl).searchParams.get('origin'), '43.78,-79.42')
  assert.equal(new URL(places.directions('Niagara Falls', '').mapsUrl).searchParams.has('origin'), false)
  assert.doesNotMatch(readFileSync(path.join(root, '.aarvis', 'places.json'), 'utf8'), /43.78/)
})

test('natural route questions work for saved and arbitrary destinations', (t) => {
  const { places } = fixture(t)
  places.save('home', 'Test home')
  places.save('work', 'Test work')
  for (const prompt of ['how long would it take me to get to work', 'how long does it take to drive to work', 'directions to work', 'take me to work', 'how long to work']) {
    const result = places.command(prompt)
    assert.ok(result?.mapsUrl, prompt)
    assert.equal(new URL(result.mapsUrl).searchParams.get('destination'), 'Test work', prompt)
  }
  const route = places.command('directions from home to work')
  assert.equal(new URL(route.mapsUrl).searchParams.get('origin'), 'Test home')
  assert.equal(new URL(places.command('directions to Niagara Falls').mapsUrl).searchParams.get('destination'), 'Niagara Falls')
  const commute = places.command('how long would it take me to get from home to work')
  assert.equal(new URL(commute.mapsUrl).searchParams.get('origin'), 'Test home')
  assert.equal(new URL(places.command('how long would it take me to get home').mapsUrl).searchParams.get('destination'), 'Test home')
  assert.match(places.context(), /Never estimate or invent/)
})

test('missing home and work destinations ask the user to save rather than inventing an address', (t) => {
  const { places } = fixture(t)
  const result = places.command('how long would it take me to get to work')
  assert.equal(result.mapsUrl, undefined)
  assert.match(result.answer, /haven't saved/)
  assert.throws(() => places.directions('work', ''), /not saved/)
  assert.throws(() => places.directions('Niagara Falls', 'home'), /not saved/)
})

test('place count limit is enforced while allowing updates', (t) => {
  const { places } = fixture(t)
  for (let index = 0; index < 50; index += 1) places.save(`place ${index}`, 'Test address')
  assert.throws(() => places.save('another place', 'Test address'), /up to 50/)
  places.save('place 0', 'Updated address')
  assert.equal(places.list().length, 50)
  assert.equal(places.list()[0].address, 'Updated address')
})
