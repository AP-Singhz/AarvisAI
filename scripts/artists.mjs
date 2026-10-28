import { existsSync, readFileSync } from 'node:fs'
import path from 'node:path'

// Names speech recognition often mangles. Add more in .aarvis/artists.json (git-ignored):
// { "artists": ["Some Artist"], "aliases": { "what it heard": "Correct Name" } }
const ARTISTS = [
  'Karan Aujla', 'Diljit Dosanjh', 'Sidhu Moose Wala', 'AP Dhillon', 'Shubh', 'Gurdas Maan', 'Babbu Maan',
  'Amrinder Gill', 'Satinder Sartaaj', 'Jass Manak', 'Guru Randhawa', 'Ammy Virk', 'Gurnam Bhullar',
  'B Praak', 'Jasmine Sandlas', 'Sunanda Sharma', 'Mankirt Aulakh', 'Harrdy Sandhu', 'Jazzy B',
  'Yo Yo Honey Singh', 'Badshah', 'Raftaar', 'DIVINE', 'Arjan Dhillon', 'Navaan Sandhu', 'Tegi Pannu',
  'Gur Sidhu', 'Jordan Sandhu', 'Kulwinder Billa', 'Sharry Mann', 'Sukhe', 'Imran Khan', 'Ikky',
  'Nimrat Khaira', 'Kaur B', 'Gippy Grewal', 'Parmish Verma', 'Jaz Dhami', 'Bohemia', 'Sajjan Adeeb',
  'Rajvir Jawanda', 'R Nait', 'Gulab Sidhu', 'Afsana Khan', 'Simar Doraha', 'Shree Brar', 'Ranjit Bawa',
  'Veet Baljit', 'Jassa Dhillon', 'Dilpreet Dhillon', 'Prem Dhillon', 'Intense', 'Talwiinder',
  'Seedhe Maut', 'Arijit Singh', 'Sonu Nigam', 'Neha Kakkar', 'Atif Aslam', 'A. R. Rahman',
  'Shreya Ghoshal', 'Jubin Nautiyal', 'Darshan Raval', 'Tony Kakkar', 'Armaan Malik', 'Pritam',
  'Honey Singh', 'Moosewala', 'Sidhu', 'Chani Nattan', 'Gur Chahal', 'Jasmeen Akhtar', 'Bilal Saeed',
]

const ALIASES = {
  'karen angels': 'Karan Aujla',
  'karan angels': 'Karan Aujla',
  'karen ojla': 'Karan Aujla',
  'karan ojla': 'Karan Aujla',
  'doodle dosanj': 'Diljit Dosanjh',
  'diljit dosanj': 'Diljit Dosanjh',
  'sidhu moosewala': 'Sidhu Moose Wala',
  'a p dhillon': 'AP Dhillon',
  'ap dillon': 'AP Dhillon',
}

export const norm = (value) => String(value).toLowerCase().replace(/[^a-z0-9 ]/g, ' ').replace(/\s+/g, ' ').trim()

// Rough sound-alike key: Indian names are often respelled by speech recognition.
function sound(value) {
  return String(value).toLowerCase().replace(/[^a-z]/g, '')
    .replace(/ph/g, 'f').replace(/ck/g, 'k').replace(/q/g, 'k').replace(/x/g, 'ks')
    .replace(/w/g, 'v').replace(/z/g, 's').replace(/c(?=[aou])/g, 'k').replace(/c/g, 's')
    .replace(/sh/g, 's').replace(/[dbgkjt]h/g, (m) => m[0])
    .replace(/[aeiouy]+/g, 'a').replace(/(.)\1+/g, '$1')
}

function distance(a, b) {
  const row = Array.from({ length: b.length + 1 }, (_, i) => i)
  for (let i = 1; i <= a.length; i += 1) {
    let prev = row[0]
    row[0] = i
    for (let j = 1; j <= b.length; j += 1) {
      const temp = row[j]
      row[j] = Math.min(row[j] + 1, row[j - 1] + 1, prev + (a[i - 1] === b[j - 1] ? 0 : 1))
      prev = temp
    }
  }
  return row[b.length]
}

const similarity = (a, b) => {
  const sa = sound(a)
  const sb = sound(b)
  return sa && sb ? 1 - distance(sa, sb) / Math.max(sa.length, sb.length) : 0
}

export function createArtistMatcher(projectRoot) {
  let personal = {}
  const file = path.join(projectRoot, '.aarvis', 'artists.json')
  if (existsSync(file)) {
    try { personal = JSON.parse(readFileSync(file, 'utf8')) } catch { personal = {} }
  }
  const names = [...ARTISTS, ...(Array.isArray(personal.artists) ? personal.artists : [])]
  const aliases = new Map(Object.entries({ ...ALIASES, ...(personal.aliases ?? {}) }).map(([k, v]) => [norm(k), v]))

  // Returns the likely intended artist, or null when nothing is close enough.
  function correct(heard, minimum = 0.7) {
    const key = norm(heard)
    if (!key) return null
    if (aliases.has(key)) return aliases.get(key)
    const exact = names.find((name) => norm(name) === key)
    if (exact) return exact
    const ranked = names.map((name) => ({ name, score: similarity(heard, name) })).sort((a, b) => b.score - a.score)
    const [best, second] = ranked
    if (!best || best.score < minimum) return null
    if (second && best.score - second.score < 0.05 && second.name !== best.name) return null
    return best.name
  }

  return { correct }
}
