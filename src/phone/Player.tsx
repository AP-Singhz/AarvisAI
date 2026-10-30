import { useState } from 'react'
import { clock, useSpotifyPlayer, type Api, type Device, type Track } from '../spotifyPlayer'
import { type WebPlayback } from '../spotifyWebPlayback'

export type { Api }

const deviceIcon = (type: string) => (/smartphone/i.test(type) ? '📱' : /computer/i.test(type) ? '💻' : /speaker|avr|stb|tv/i.test(type) ? '🔊' : '🎧')
const label = (device: Device) => device.name
const embedKey = 'aarvis.spotify-embed.v1'
const spotifyUri = /^spotify:(track|album|playlist|artist|episode|show):([A-Za-z0-9]{22})$/

function embedUrl(uri: string) {
  const match = spotifyUri.exec(uri)
  return match ? `https://open.spotify.com/embed/${match[1]}/${match[2]}?utm_source=aarvis&theme=0` : ''
}

// Accepts a pasted share link (open.spotify.com/track/...) or a spotify: URI so songs load without the Web API.
function linkToUri(text: string) {
  const match = /(?:open\.spotify\.com\/(?:intl-[a-z-]+\/)?|spotify:)(track|album|playlist|artist|episode|show)[/:]([A-Za-z0-9]{22})/.exec(text.trim())
  return match ? `spotify:${match[1]}:${match[2]}` : ''
}

function openUrl(uri: string) {
  const match = spotifyUri.exec(uri)
  return match ? `https://open.spotify.com/${match[1]}/${match[2]}` : 'https://open.spotify.com'
}

export default function Player({ api, connected, visible, web, onSetup }: { api: Api; connected: boolean; visible: boolean; web: WebPlayback; onSetup: () => void }) {
  const player = useSpotifyPlayer({ api, where: 'phone', connected, visible, web })
  const { now, devices, error, progress, query, results, working, target, pending, own, source, heard } = player
  const [embedded, setEmbedded] = useState(() => localStorage.getItem(embedKey) ?? '')

  if (!connected) {
    return (
      <div className="ph-music">
        <div className="ph-card ph-note">
          <p>Spotify isn’t connected yet. Sign in once and Aarvis remembers it on your PC and this phone.</p>
          <button type="button" className="ph-pill" onClick={() => void web.reconnect()}>Connect Spotify</button>
        </div>
      </div>
    )
  }

  const searchForm = (onLink?: (uri: string) => void) => (
    <form className="ph-task-add" onSubmit={(event) => {
      const linked = onLink && linkToUri(query)
      if (linked) { event.preventDefault(); onLink(linked) } else void player.search(event)
    }}>
      <input value={query} onChange={(event) => player.setQuery(event.target.value)} placeholder={onLink ? 'Search songs or paste a Spotify link' : 'Search songs'} enterKeyHint="search" maxLength={200} aria-label="Search Spotify" />
      <button type="submit" disabled={!query.trim() || player.searching} aria-label="Search">{player.searching ? '…' : '⌕'}</button>
    </form>
  )

  const resultList = (pick: (item: Track) => void) => results && (
    <ul className="ph-results">
      {results.length === 0 && <li className="ph-empty">No songs found.</li>}
      {results.map((item) => (
        <li key={item.uri}>
          <button type="button" onClick={() => pick(item)} disabled={working}>
            <span className="ph-thumb" style={item.image ? { backgroundImage: `url(${item.image})` } : undefined} />
            <span className="ph-result-text"><strong>{item.name}</strong><span>{item.artists}</span></span>
          </button>
        </li>
      ))}
    </ul>
  )

  const deviceList = (
    <div className="ph-devices">
      {devices.length === 0 && <p className="ph-empty">No devices ready yet. Player options are in ⚙ Settings.</p>}
      {devices.map((device) => {
        const selected = target ? device.id === target : device.id === own?.id
        return (
          <button key={device.id} type="button" className={selected ? 'is-active' : ''} disabled={working} onClick={() => void player.chooseDevice(device)}>
            <span aria-hidden="true">{deviceIcon(device.type)}</span>{device.name}
            {selected ? <b>Playing here</b> : device.id === own?.id ? <b>Default</b> : null}
          </button>
        )
      })}
    </div>
  )

  // iPhone Safari often can't run Spotify's web player SDK, so the tile hosts Spotify's own embedded player instead.
  // Signed in to open.spotify.com once in this browser, it plays full songs right here and Safari remembers the login.
  if (!web.deviceId && !target) {
    const uri = embedded || heard?.uri || ''
    const src = embedUrl(uri)
    const load = (item: Pick<Track, 'uri'>) => {
      setEmbedded(item.uri)
      try { localStorage.setItem(embedKey, item.uri) } catch { /* private mode: still plays, just not remembered */ }
      player.setQuery('')
      player.clearResults()
    }
    return (
      <div className="ph-music">
        <section className="ph-embed">
          {src
            ? <iframe key={src} title="Spotify player" src={src} allow="autoplay; clipboard-write; encrypted-media; fullscreen; picture-in-picture" loading="lazy" />
            : <p className="ph-empty">Search a song below and it plays right here.</p>}
        </section>
        <p className="ph-source">SOURCE · SPOTIFY IN AARVIS{web.connecting ? ' · STARTING FULL PLAYER…' : ''}</p>
        {error && <p className="ph-card ph-note" role="alert">{error}</p>}
        {searchForm((linked) => load({ uri: linked }))}
        {resultList(load)}
        <div className="ph-card ph-note ph-embed-help">
          <p>Only hearing 30-second previews? Sign in to Spotify once in this browser and full songs play here from then on.</p>
          <div className="ph-embed-actions">
            <a className="ph-pill" href="https://accounts.spotify.com/login?continue=https%3A%2F%2Fopen.spotify.com%2F" target="_blank" rel="noreferrer">Sign in to Spotify</a>
            <a className="ph-pill" href={openUrl(uri)} target="_blank" rel="noreferrer">Open in Spotify app</a>
          </div>
        </div>
        <div className="ph-section"><span>Or play on</span><button type="button" onClick={() => void player.refresh()}>Refresh</button></div>
        {deviceList}
        {!web.connecting && <button type="button" className="ph-card ph-note ph-setup-link" onClick={onSetup}>Full in-app player options <b>Settings ›</b></button>}
      </div>
    )
  }

  const track = now?.track
  const length = track?.durationMs || 0
  const percent = length ? Math.min(100, (progress / length) * 100) : 0

  return (
    <div className="ph-music">
      <section className="ph-player">
        <div className="ph-art" style={track?.image ? { backgroundImage: `url(${track.image})` } : undefined}>
          {!track?.image && <span aria-hidden="true">♫</span>}
        </div>
        <div className="ph-track">
          <strong>{track?.name ?? 'Nothing playing'}</strong>
          <span>{track ? track.artists : 'Search a song below'}</span>
        </div>
        <div className="ph-progress" aria-hidden="true"><i style={{ width: `${percent}%` }} /></div>
        <div className="ph-times"><span>{track ? clock(progress) : '0:00'}</span><span>{track ? clock(length) : '0:00'}</span></div>
        <div className="ph-controls">
          <button type="button" className={`ph-ctl${now?.shuffle ? ' is-on' : ''}`} onClick={() => void player.shuffle()} aria-pressed={Boolean(now?.shuffle)} aria-label="Shuffle" disabled={working}>⤮</button>
          <button type="button" className="ph-ctl" onClick={() => void player.control('previous')} aria-label="Previous" disabled={working}>⏮</button>
          <button type="button" className="ph-ctl ph-play" onClick={() => void player.control(now?.isPlaying ? 'pause' : 'resume')} aria-label={now?.isPlaying ? 'Pause' : 'Play'} disabled={working}>{now?.isPlaying ? '⏸' : '▶'}</button>
          <button type="button" className="ph-ctl" onClick={() => void player.control('next')} aria-label="Next" disabled={working}>⏭</button>
          <span className="ph-ctl ph-spacer" aria-hidden="true" />
        </div>
        <p className="ph-source">SOURCE · {source ? label(source).toUpperCase() : 'PLAYER OFFLINE'}</p>
      </section>

      {pending && <p className="ph-card ph-note">“{pending.name}” will start as soon as the device appears.</p>}
      {error && <p className="ph-card ph-note" role="alert">{error}</p>}
      {searchForm()}
      {resultList((item) => void player.playTrack(item))}

      <div className="ph-section"><span>Play on</span><button type="button" onClick={() => void player.refresh()}>Refresh</button></div>
      {deviceList}
    </div>
  )
}
