import { clock, useSpotifyPlayer, type Api } from './spotifyPlayer'
import { type WebPlayback } from './spotifyWebPlayback'
import { useState } from 'react'
import { Pagination, PagedText, usePagination } from './Pagination'

export default function DesktopPlayer({ api, connected, web, visible, compact = false, onExpand, onSetup }: { api: Api; connected: boolean; web: WebPlayback; visible: boolean; compact?: boolean; onExpand?: () => void; onSetup?: () => void }) {
  const player = useSpotifyPlayer({ api, where: 'pc', connected, visible, web })
  const { now, devices, error, progress, query, results, working, target, own, source } = player

  const track = now?.track
  const length = track?.durationMs || 0
  const percent = length ? Math.min(100, (progress / length) * 100) : 0
  const [tab, setTab] = useState('player')
  const searchPages = usePagination(results ?? [], 3)
  const devicePages = usePagination(devices, 3)

  if (compact) return <section className="panel compact-player" aria-label="Spotify mini player">
    <header className="widget-heading"><div><p className="eyebrow">SPOTIFY · IN-APP PLAYER</p><h2>{track ? track.name : 'Your soundtrack'}</h2></div><button type="button" onClick={onExpand}>{connected ? 'Music' : 'Connect'}</button></header>
    <div className="compact-track">
      <div className="compact-art" style={track?.image ? { backgroundImage: `url(${track.image})` } : undefined} aria-hidden="true">{!track?.image && '♫'}</div>
      <div><p>{track?.artists ?? (connected ? 'Premium web playback · starts only on request' : 'Connect Spotify once in Connections')}</p>
        {connected && <div className="compact-controls">
          <button type="button" onClick={() => void player.control('previous')} disabled={working} aria-label="Previous song">⏮</button>
          <button type="button" onClick={() => void player.control(now?.isPlaying ? 'pause' : 'resume')} disabled={working} aria-label={now?.isPlaying ? 'Pause song' : 'Play song'}>{now?.isPlaying ? '⏸' : '▶'}</button>
          <button type="button" onClick={() => void player.control('next')} disabled={working} aria-label="Next song">⏭</button>
        </div>}
      </div>
    </div>
    {(error || (!web.deviceId && !web.external && !web.connecting)) && <button type="button" className="compact-error" role="status" title={error || web.status} onClick={() => (error ? onExpand?.() : onSetup?.())}>{error || web.status}</button>}
  </section>

  return (
    <section className="panel dp-panel" id="music" aria-label="Spotify player">
      <div className="panel-header">
        <div>
          <p className="eyebrow">SPOTIFY · PLAYS ON THIS PC</p>
          <h2>Now playing</h2>
        </div>
        <div className="view-tabs" role="group" aria-label="Music sections">
          {['player', 'search', 'devices'].map((id) => <button key={id} type="button" aria-pressed={tab === id} onClick={() => setTab(id)}>{id.charAt(0).toUpperCase() + id.slice(1)}</button>)}
        </div>
        <span className="panel-date">{!connected ? 'NOT CONNECTED' : source ? source.name.toUpperCase() : web.connecting ? 'CONNECTING…' : 'PLAYER OFFLINE'}</span>
      </div>

      {!connected ? (
        <p className="panel-description">Connect Spotify once in Settings to control music here.</p>
      ) : (
        <div className="dp-body">
          <div hidden={tab !== 'player'} className="dp-now">
            <div className="dp-art" style={track?.image ? { backgroundImage: `url(${track.image})` } : undefined}>{!track?.image && <span aria-hidden="true">♫</span>}</div>
            <div className="dp-info">
              <strong>{track?.name ?? 'Nothing playing'}</strong>
              <span>{track ? track.artists : 'Search a song, or say “play …”'}</span>
              <div className="dp-bar" aria-hidden="true"><i style={{ width: `${percent}%` }} /></div>
              <div className="dp-times"><span>{track ? clock(progress) : '0:00'}</span><span>{track ? clock(length) : '0:00'}</span></div>
              <div className="dp-controls">
                <button type="button" className={now?.shuffle ? 'is-on' : ''} onClick={() => void player.shuffle()} aria-pressed={Boolean(now?.shuffle)} aria-label="Shuffle" disabled={working}>⤮</button>
                <button type="button" onClick={() => void player.control('previous')} aria-label="Previous" disabled={working}>⏮</button>
                <button type="button" className="dp-play" onClick={() => void player.control(now?.isPlaying ? 'pause' : 'resume')} aria-label={now?.isPlaying ? 'Pause' : 'Play'} disabled={working}>{now?.isPlaying ? '⏸' : '▶'}</button>
                <button type="button" onClick={() => void player.control('next')} aria-label="Next" disabled={working}>⏭</button>
              </div>
              <p className="dp-hint">{source ? `Play on: ${source.name}` : web.connecting ? 'Starting the in-app player…' : <>Player offline. <button type="button" className="dp-link" onClick={onSetup}>Fix in Settings</button></>}</p>
            </div>
          </div>

          <div hidden={tab !== 'search' && tab !== 'devices'} className="dp-side">
            <form hidden={tab !== 'search'} className="dp-search" onSubmit={(event) => { searchPages.setPage(0); void player.search(event) }}>
              <input value={query} onChange={(event) => player.setQuery(event.target.value)} placeholder="Search songs" maxLength={100} aria-label="Search Spotify" />
              <button type="submit" disabled={!query.trim() || player.searching}>{player.searching ? '…' : 'Search'}</button>
            </form>
            {working && !error && <p className="dp-hint">Working…</p>}
            {tab === 'search' && results && (
              <ul className="dp-results">
                {results.length === 0 && <li className="dp-hint">No songs found.</li>}
                {searchPages.items.map((item) => (
                  <li key={item.uri}>
                    <button type="button" onClick={() => void player.playTrack(item)} disabled={working}>
                      <span className="dp-thumb" style={item.image ? { backgroundImage: `url(${item.image})` } : undefined} />
                      <span><strong>{item.name}</strong><em>{item.artists}</em></span>
                    </button>
                  </li>
                ))}
              </ul>
            )}
            {tab === 'search' && <Pagination {...searchPages} label="Spotify results pages" />}
            {tab === 'devices' && devices.length === 0 && <p>No devices ready. Player options are in Settings → Music.</p>}
            {tab === 'devices' && devices.length > 0 && (
              <div className="dp-devices">
                <span className="dp-label">PLAY ON</span>
                {devicePages.items.map((device) => {
                  const selected = target ? device.id === target : device.id === own?.id
                  return (
                    <button key={device.id} type="button" className={selected ? 'is-active' : ''} disabled={working} onClick={() => void player.chooseDevice(device)}>
                      {device.name}{selected ? ' · here' : device.id === own?.id ? ' · default' : ''}
                    </button>
                  )
                })}
              </div>
            )}
            {tab === 'devices' && <Pagination {...devicePages} label="Spotify devices pages" />}
          </div>
          {error && <div role="alert"><PagedText key={error} text={error} size={160} /></div>}
        </div>
      )}
    </section>
  )
}
