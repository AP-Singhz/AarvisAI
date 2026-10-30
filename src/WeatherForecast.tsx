import type { LocalContext } from './localContext'
import './weather.css'

export function weatherIcon(description: string) {
  if (/thunder/i.test(description)) return 'ϟ'
  if (/snow|flurr/i.test(description)) return '❄'
  if (/rain|drizzle|shower/i.test(description)) return '☂'
  if (/fog|mist/i.test(description)) return '≋'
  if (/cloud|overcast/i.test(description)) return '☁'
  return '☀'
}

export default function WeatherForecast({ context, error, onRefresh, onSetup }: {
  context: LocalContext | null; error: string; onRefresh: () => void; onSetup?: () => void
}) {
  const weather = context?.weather
  return (
    <section className="panel forecast-panel" aria-label="Seven-day weather forecast">
      <header className="widget-heading">
        <div><p className="eyebrow">WEATHER · NEXT 7 DAYS</p><h2>{context?.source === 'device' ? 'Near your device' : context?.source === 'home' ? 'At home' : 'Toronto · GTA default'}</h2></div>
        <div className="widget-actions"><button type="button" onClick={onRefresh} aria-label="Refresh forecast">Refresh</button>{onSetup && weather?.provider !== 'Google Weather' && <button type="button" onClick={onSetup}>Setup</button>}</div>
      </header>
      {weather ? <>
        <div className="weather-current">
          <strong>{Math.round(weather.temperature)}°<small>C</small></strong>
          <span>{weather.description}<small>Feels {Math.round(weather.feelsLike)}° · Wind {weather.windKmh} km/h</small></span>
          <span className="weather-source">Updated {new Date(weather.fetchedAt).toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' })}<small>{weather.provider === 'Google Weather' ? 'Google Maps' : 'Open-Meteo'}</small></span>
        </div>
        <div className="forecast-days">
          {weather.daily.map((day, index) => <article key={day.date} className="forecast-day" aria-label={`Forecast ${day.date}`}>
            <time dateTime={day.date}>{index === 0 ? 'Today' : new Date(`${day.date}T12:00:00`).toLocaleDateString('en-CA', { weekday: 'short' })}</time>
            <span className="weather-symbol" aria-hidden="true">{weatherIcon(day.description)}</span>
            <strong>{Math.round(day.high)}° <span>{Math.round(day.low)}°</span></strong>
            <small className="forecast-condition" title={day.description}>{day.description}</small>
            <small>{day.rainChance}% precip.</small>
          </article>)}
        </div>
        <p className="forecast-attribution">Weather: {weather.provider === 'Google Weather' ? <a href="https://maps.google.com" target="_blank" rel="noopener noreferrer">Google Maps</a> : <a href="https://open-meteo.com/" target="_blank" rel="noopener noreferrer">Open-Meteo</a>} · °C / km/h · {weather.timezone}{context?.source === 'default' ? ' · Device location not shared' : ''}</p>
        {context?.providerNotice && <p className="widget-warning" role="status" title={context.providerNotice}>Google Weather unavailable · Open-Meteo fallback active.</p>}
      </> : <p className="widget-warning" role="status">{error || context?.weatherError || 'Loading seven-day forecast…'}</p>}
    </section>
  )
}
