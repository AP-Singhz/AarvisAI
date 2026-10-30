import { clock, useSpotifyPlayer, type Api, type Device } from '../spotifyPlayer'
import { type WebPlayback } from '../spotifyWebPlayback'

export type { Api }

const deviceIcon = (type: string) => (/smartphone/i.test(type) ? '📱' : /computer/i.test(type) ? '💻' : /speaker|avr|stb|tv/i.test(type) ? '🔊' : '🎧')
const label = (device: Device) => device.name

export default function Player({ api, connected, visible, web, onSetup }: { api: Api; connected: boolean; visible: boolean; web: WebPlayback; onSetup: () => void }) {
  const player = useSpotifyPlayer({ api, where: 'phone', connected, visible, web })
  const { now, devices, error, progress, query, results, working, target, pending, own, source } = player

  if (!connected) {
    return (
      <div className="ph-music">
        <p className="ph-empty">Spotify isn’t connected yet. Open Aarvis on your PC, go to Connections, and click Connect under Spotify.</p>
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
        <p className="ph-source">SOURCE · {source ? label(source).toUpperCase() : web.connecting ? 'STARTING IN-APP PLAYER…' : 'PLAYER OFFLINE'}</p>
      </section>
      {!source && !web.connecting && !web.external && <button type="button" className="ph-card ph-note ph-setup-link" onClick={onSetup}>{web.status} <b>Fix in Settings ›</b></button>}

      {web.external && !source && (
        <div className="ph-card ph-note">
          <p>Your iPhone shows up in Spotify only while its app is open. {pending ? `“${pending.name}” will start as soon as it does.` : 'Open it, then come back here.'}</p>
          <a className="ph-pill" href="spotify://">Open Spotify</a>
        </div>
      )}
      {error && <p className="ph-card ph-note" role="alert">{error}</p>}

      <form className="ph-task-add" onSubmit={(event) => void player.search(event)}>
        <input value={query} onChange={(event) => player.setQuery(event.target.value)} placeholder="Search songs" enterKeyHint="search" maxLength={100} aria-label="Search Spotify" />
        <button type="submit" disabled={!query.trim() || player.searching} aria-label="Search">{player.searching ? '…' : '⌕'}</button>
      </form>

      {results && (
        <ul className="ph-results">
          {results.length === 0 && <li className="ph-empty">No songs found.</li>}
          {results.map((item) => (
            <li key={item.uri}>
              <button type="button" onClick={() => void player.playTrack(item)} disabled={working}>
                <span className="ph-thumb" style={item.image ? { backgroundImage: `url(${item.image})` } : undefined} />
                <span className="ph-result-text"><strong>{item.name}</strong><span>{item.artists}</span></span>
              </button>
            </li>
          ))}
        </ul>
      )}

      <div className="ph-section"><span>Play on</span><button type="button" onClick={() => void player.refresh()}>Refresh</button></div>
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
    </div>
  )
}
