export type PhoneTask = {
  id: string
  title: string
  completed: boolean
  createdAt: string
}

export type LocalCommand =
  | { type: 'add'; title: string }
  | { type: 'complete'; id: string; title: string }
  | { type: 'list' }
  | { type: 'music'; action: 'pause' | 'resume' | 'next' | 'previous' }
  | { type: 'play'; query: string }
  | { type: 'remind'; minutes: number; text: string; label: string }

const clean = (value: string) => value.trim().replace(/^["“'‘]+|["”'’]+$/g, '').replace(/[.!?]+$/, '').trim()

const numberWords: Record<string, number> = {
  a: 1, an: 1, one: 1, two: 2, three: 3, four: 4, five: 5, ten: 10, fifteen: 15, twenty: 20, thirty: 30, forty: 40, 'forty five': 45, sixty: 60,
}

// "in 10 minutes", "in an hour", "at 7pm", "at 8:30 am" -> minutes from now
function minutesUntil(when: string, now = new Date()): { minutes: number; label: string } | null {
  const relative = /^(?:in|after)\s+(\d+|[a-z]+(?:\s+five)?)\s*(minutes?|mins?|hours?|hrs?)$/i.exec(when.trim())
  if (relative) {
    const amount = /^\d+$/.test(relative[1]) ? Number(relative[1]) : numberWords[relative[1].toLowerCase()]
    if (!amount) return null
    const minutes = /^h/i.test(relative[2]) ? amount * 60 : amount
    return { minutes, label: `in ${amount} ${/^h/i.test(relative[2]) ? (amount === 1 ? 'hour' : 'hours') : (amount === 1 ? 'minute' : 'minutes')}` }
  }
  const absolute = /^at\s+(\d{1,2})(?::(\d{2}))?\s*(a\.?m\.?|p\.?m\.?)?$/i.exec(when.trim())
  if (absolute) {
    let hour = Number(absolute[1])
    const minute = Number(absolute[2] ?? 0)
    const meridiem = absolute[3]?.toLowerCase().replace(/\./g, '')
    if (hour > 23 || minute > 59 || (meridiem && hour > 12)) return null
    if (meridiem === 'pm' && hour < 12) hour += 12
    if (meridiem === 'am' && hour === 12) hour = 0
    const target = new Date(now)
    target.setHours(hour, minute, 0, 0)
    // Without am/pm, pick the next time that clock reading occurs.
    if (!meridiem && target.getTime() <= now.getTime() && hour < 12) target.setHours(hour + 12)
    if (target.getTime() <= now.getTime()) target.setDate(target.getDate() + 1)
    return {
      minutes: Math.max(1, Math.round((target.getTime() - now.getTime()) / 60_000)),
      label: `at ${target.toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' })}`,
    }
  }
  return null
}

// Task commands are handled on the phone itself, so adding and checking off tasks works even when the PC or its AI is unreachable.
export function parseLocalCommand(raw: string, tasks: PhoneTask[], musicOn = false): LocalCommand | null {
  const text = raw.trim().replace(/^(?:hey\s+)?aarvis[,.\s]+/i, '').replace(/^please\s+/i, '')

  const leading = /^(?:remind|ping|call|notify)\s+me\s+((?:in|after)\s+.+?|at\s+\d.*?)(?:\s+(?:to|about|that)\s+(.+))?$/i.exec(text)
  const trailing = /^(?:remind|ping|call)\s+me\s+to\s+(.+?)\s+((?:in|after)\s+.+|at\s+\d.*)$/i.exec(text)
  const reminder = leading ? { when: leading[1], what: leading[2] } : trailing ? { when: trailing[2], what: trailing[1] } : null
  if (reminder) {
    const parsed = minutesUntil(clean(reminder.when))
    if (parsed) return { type: 'remind', minutes: parsed.minutes, label: parsed.label, text: clean(reminder.what ?? '') || 'Checking in, as you asked' }
  }

  if (musicOn) {
    const control = /^(pause|stop|resume|continue|next|skip|previous|go back)(?:\s+(?:the\s+)?(?:music|song|track|spotify|playing))?[.!]*$/i.exec(text)
    if (control) {
      const word = control[1].toLowerCase()
      const action = ({ stop: 'pause', continue: 'resume', skip: 'next', 'go back': 'previous' } as Record<string, string>)[word] ?? word
      return { type: 'music', action: action as 'pause' | 'resume' | 'next' | 'previous' }
    }
    const play = /^(?:play|put on|queue up)\s+(.+?)(?:\s+(?:on|in)\s+spotify)?$/i.exec(text)
    if (play) return { type: 'play', query: clean(play[1]).replace(/^(?:some\s+)?/i, '') }
  }

  const add =
    /^(?:add|create|make|new)\s+(?:a\s+|an\s+)?(?:new\s+)?(?:task|to-?do|reminder)\s*(?:to|called|named|for|:|-)?\s*(.+)$/i.exec(text) ??
    /^(?:add|put)\s+(.+?)\s+(?:to|on|onto|in)\s+(?:my\s+|the\s+)?(?:tasks?|to-?do(?:\s+list)?|list)$/i.exec(text) ??
    /^remind me\s+to\s+(.+)$/i.exec(text)
  if (add) {
    const title = clean(add[1])
    if (title) return { type: 'add', title: title.charAt(0).toUpperCase() + title.slice(1).slice(0, 119) }
  }

  const done = /^(?:complete|finish|finished|check off|tick off|mark)\s+(.+?)(?:\s+(?:as\s+)?(?:done|complete|completed|finished))?$/i.exec(text) ??
    /^(?:i(?:'ve|\s+have)?\s+)?(?:finished|completed|done with)\s+(.+)$/i.exec(text)
  if (done) {
    const needle = clean(done[1]).replace(/^(?:the\s+|my\s+)?(?:task\s+)?(?:to\s+)?/i, '').toLowerCase()
    if (needle) {
      const matches = tasks.filter((task) => {
        if (task.completed) return false
        const title = task.title.toLowerCase()
        return title.includes(needle) || needle.includes(title)
      })
      // Ambiguous or unknown names go to the AI, which can see the whole list.
      if (matches.length === 1) return { type: 'complete', id: matches[0].id, title: matches[0].title }
    }
  }

  if (/^(?:what(?:'s|\s+is|\s+are)?|show|read|list|tell me)\b.*\b(?:my\s+(?:tasks?|to-?dos?)|to-?do list)\b/i.test(text) ||
    /^(?:my\s+)?(?:tasks?|to-?do list)\??$/i.test(text)) {
    return { type: 'list' }
  }
  return null
}

export function describeTasks(tasks: PhoneTask[]) {
  const open = tasks.filter((task) => !task.completed)
  if (!open.length) return 'You have no open tasks.'
  return `You have ${open.length} open task${open.length === 1 ? '' : 's'}: ${open.slice(0, 8).map((task) => task.title).join(', ')}${open.length > 8 ? ', and more' : ''}.`
}
