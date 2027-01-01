// ---------- « Plus tard » : les jours proposés, et la date tapée ----------
// Les mêmes mots et le même ordre que sur le site.
import { dayOf } from './urgency'

const MONTHS = ['janvier', 'février', 'mars', 'avril', 'mai', 'juin', 'juillet', 'août', 'septembre', 'octobre', 'novembre', 'décembre']
const WEEKDAYS = ['dimanche', 'lundi', 'mardi', 'mercredi', 'jeudi', 'vendredi', 'samedi']

export type DayChoice = { label: string; until: string }

// Midi : un changement d'heure ne fait pas sauter un jour.
function noon(day: string): Date {
  return new Date(Number(day.slice(0, 4)), Number(day.slice(5, 7)) - 1, Number(day.slice(8, 10)), 12)
}

function plus(today: string, days: number): string {
  const at = noon(today)
  at.setDate(at.getDate() + days)
  return dayOf(at.getTime())
}

const dayNumber = (at: Date) => (at.getDate() === 1 ? '1er' : String(at.getDate()))

// « mardi 12 janvier 2027 ».
export function longDay(day: string): string {
  const at = noon(day)
  return `${WEEKDAYS[at.getDay()]} ${dayNumber(at)} ${MONTHS[at.getMonth()]} ${at.getFullYear()}`
}

// Le jour de l'échéance s'il est à venir, demain, le lundi qui vient, dans une semaine ; deux choix
// qui tombent le même jour n'en font qu'un, le premier.
export function dayChoices(now: number, due?: string): DayChoice[] {
  const today = dayOf(now)
  const planned = due && due > today ? noon(due) : undefined
  const all = [
    ...(planned ? [{ label: `Le ${dayNumber(planned)} ${MONTHS[planned.getMonth()]}, jour prévu`, until: due! }] : []),
    { label: 'Demain', until: plus(today, 1) },
    { label: 'Lundi', until: plus(today, (8 - noon(today).getDay()) % 7 || 7) },
    { label: 'Dans une semaine', until: plus(today, 7) },
  ]
  return all.filter((one, at) => all.findIndex(other => other.until === one.until) === at)
}

// Une date tapée : « 12/01 », « 12/01/2027 », « 12 janvier », « 2027-01-12 ». Sans année : celle en cours,
// ou la suivante quand le jour serait passé de plus de six mois. undefined : illisible, ou pas après aujourd'hui.
export function typedDay(text: string, now: number): string | undefined {
  const today = dayOf(now)
  const typed = text.trim().toLowerCase().replace(/\s+/g, ' ')
  const iso = /^(\d{4})-(\d{2})-(\d{2})$/.exec(typed)
  const slash = /^(\d{1,2})\/(\d{1,2})(?:\/(\d{4}))?$/.exec(typed)
  const words = /^(\d{1,2})(?:er)? (\p{L}+)(?: (\d{4}))?$/u.exec(typed)
  const [day, month, year] = iso ? [Number(iso[3]), Number(iso[2]), iso[1]]
    : slash ? [Number(slash[1]), Number(slash[2]), slash[3]]
      : words ? [Number(words[1]), MONTHS.indexOf(words[2]!) + 1, words[3]]
        : [0, 0, undefined]
  if (!day || !month) return undefined
  const on = (of: number) => {
    const at = new Date(of, month - 1, day, 12)
    return at.getDate() === day && at.getMonth() === month - 1 ? dayOf(at.getTime()) : undefined
  }
  const current = Number(today.slice(0, 4))
  let until = on(year ? Number(year) : current)
  if (!year && (!until || until < plus(today, -183))) until = on(current + 1) ?? until
  return until && until > today ? until : undefined
}
