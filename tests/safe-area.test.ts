import fs from 'node:fs'
import path from 'node:path'

const ROOT = path.resolve(__dirname, '..')

function source(file: string): string {
  return fs.readFileSync(path.join(ROOT, file), 'utf8')
}

// Both navigators hide the header, so each screen owns its top edge. A fixed
// padding token puts the title under the status bar on Android edge-to-edge
// and under the Dynamic Island on iOS — the inset is the only honest value.
const SCREENS = [
  'app/(tabs)/tasks.tsx',
  'app/(tabs)/research.tsx',
  'app/(tabs)/voice.tsx',
  'app/(tabs)/settings.tsx',
  'app/auth.tsx',
  'app/image.tsx',
  'app/send.tsx',
  'components/chat/chat.tsx',
]

test('every screen that owns its top edge pads by the safe-area inset', () => {
  for (const file of SCREENS) {
    const screen = source(file)
    expect(screen).toContain("from 'react-native-safe-area-context'")
    expect(screen).toContain('useSafeAreaInsets()')
    expect(screen).toMatch(/\bpt[=:]\s*\{?insets\.top\b/)
  }
})

test('the Voice tab clears the status bar like the other tabs instead of a fixed padding token', () => {
  const voice = source('app/(tabs)/voice.tsx')
  expect(voice).toContain('pt={insets.top + 16}')
  expect(voice).not.toMatch(/pt="\$\d/)

  const tasks = source('app/(tabs)/tasks.tsx')
  expect(tasks).toContain('pt: insets.top + 16')
})
