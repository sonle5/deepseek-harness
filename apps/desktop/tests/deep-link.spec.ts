import { expect, it } from 'vitest'
import { desktopThreadLink, findDesktopLink, parseDesktopLink } from '../src/deep-link.ts'

const SCHEMES = ['nexus-superharness', 'dsh'] as const

it.each([
  ['dsh://open', { kind: 'open' }],
  ['nexus-superharness://open/', { kind: 'open' }],
  ['dsh://thread/session-0b5c1c1e-9d55-4a43-8f43-0a1e3c4c5d6e', { kind: 'thread', sessionId: 'session-0b5c1c1e-9d55-4a43-8f43-0a1e3c4c5d6e' }],
  ['nexus-superharness://thread/session-1/', { kind: 'thread', sessionId: 'session-1' }],
  ['dsh://thread/session-schedule%3Aa', { kind: 'thread', sessionId: 'session-schedule:a' }],
])('reads %s', (url, link) => {
  expect(parseDesktopLink(url, SCHEMES)).toEqual(link)
})

it.each([
  'https://thread/session-1', 'dsh://other/session-1', 'dsh://open/session-1', 'dsh://thread/', 'dsh://thread/a/b',
  'dsh://thread/%E0%A4%A', 'dsh://thread/session%201', 'dsh://user:secret@thread/session-1', 'dsh://thread:8080/session-1',
  `dsh://thread/${'a'.repeat(201)}`, 'not a url',
])('ignores %s', (url) => {
  expect(parseDesktopLink(url, SCHEMES)).toBeUndefined()
})

it('formats links that read back as the same Session', () => {
  const link = desktopThreadLink('nexus-superharness', 'session-schedule:a')
  expect(link).toBe('nexus-superharness://thread/session-schedule%3Aa')
  expect(parseDesktopLink(link, SCHEMES)).toEqual({ kind: 'thread', sessionId: 'session-schedule:a' })
})

it('finds the last application link among launch arguments', () => {
  expect(findDesktopLink(['/app', '--flag', 'dsh://thread/a', 'dsh://thread/b', 'dsh://bad'], SCHEMES))
    .toEqual({ kind: 'thread', sessionId: 'b' })
  expect(findDesktopLink(['/app', 'https://example.com', '--dsh-desktop-build=1:abc'], SCHEMES)).toBeUndefined()
})
