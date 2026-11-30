// Notes in the Margins — central configuration.
// Change names, labels, colors, limits and layout here. Most tweaks need no other file.

export const CONFIG = {
  appName: 'Notes in the Margins',
  shortName: 'Margins',
  schemaVersion: 1,
  backupFormatVersion: 1,
  backupExtension: 'nitm',

  // Time-of-day labels. Start times are 24-hour "HH:MM". Each label runs until the next one starts.
  // Order does not matter; the list wraps around midnight.
  timeLabels: [
    { start: '02:00', label: 'Early Morning' },
    { start: '05:00', label: 'Mid Morning' },
    { start: '09:00', label: 'Late Morning' },
    { start: '12:00', label: 'Early Afternoon' },
    { start: '14:00', label: 'Mid Afternoon' },
    { start: '16:00', label: 'Late Afternoon' },
    { start: '18:00', label: 'Evening' },
    { start: '21:00', label: 'Night' },
    { start: '23:00', label: 'Midnight' },
    { start: '00:30', label: 'Late Night' },
  ],

  recentCount: 10,          // cards in the dashboard's Recent row
  trashDays: 30,
  undoWindowHours: 24,
  undoMaxSteps: 300,
  backupReminderDays: 7,
  softLockYears: 2,          // used in v2
  importSnapshotsKept: 3,
  autosaveDelayMs: 600,

  // Key derivation strength for the passphrase. Higher is slower to unlock and harder to guess.
  pbkdf2Iterations: 600000,

  // Extras shown in the bar under the toolbar. Remove a key to hide it everywhere.
  extras: ['mood', 'cycle'],
  extraLabels: { mood: 'Mood', cycle: 'Cycle day' },

  // Free services used by extras (no account needed).
  weatherUrl: (lat, lon) =>
    `https://api.open-meteo.com/v1/forecast?latitude=${lat}&longitude=${lon}&current=temperature_2m,weather_code&temperature_unit=fahrenheit`,
  placeUrl: (lat, lon) =>
    `https://api.bigdatacloud.net/data/reverse-geocode-client?latitude=${lat}&longitude=${lon}&localityLanguage=en`,

  // Toolbar: two rows that scroll sideways. Each item is a command name from editor.js.
  toolbar: [
    // One row that scrolls sideways. The first nine show without scrolling on an iPhone.
    ['indent', 'outdent', 'checklist', 'bold', 'italic', 'heading', 'subheading', 'undo', 'redo',
      'spacing', 'entrylink', 'bullets', 'numbers', 'body', 'underline', 'strike', 'highlight', 'link'],
  ],

  // Collection icons and colors offered when you make or edit a collection.
  collectionIcons: ['folder', 'book', 'heart', 'star', 'moon', 'sun', 'leaf', 'home', 'briefcase', 'plane', 'cart', 'music', 'bulb', 'camera', 'gift', 'coffee', 'paw', 'people', 'checklist', 'journal'],
  collectionColors: ['#7FA7FF', '#7FB3A0', '#E3B66B', '#E58F8F', '#B79CF2', '#6CC5C9', '#A9B4CC'],

  // Colors. Dark mode is the deep navy look; light mode follows the phone setting.
  colors: {
    dark: {
      bg: '#0E1626', surface: '#152036', surface2: '#1C2A45', border: '#2A3A5C',
      text: '#E6EAF2', textSoft: '#A9B4CC', textFaint: '#76829C',
      accent: '#7FA7FF', accentText: '#0E1626', check: '#7FB3A0', danger: '#FF8A8A', highlight: '#5A4A1A',
    },
    light: {
      bg: '#F4F6FA', surface: '#FFFFFF', surface2: '#EDF0F6', border: '#D5DBE7',
      text: '#14203A', textSoft: '#4A5672', textFaint: '#7A859E',
      accent: '#2D4FA8', accentText: '#FFFFFF', check: '#2F7A5E', danger: '#B3261E', highlight: '#FFF1A8',
    },
  },

  // Spacing choices. Line = space between lines in a paragraph; paragraph = gap after each
  // paragraph or list item. Defaults are set in Settings; the toolbar overrides selected text.
  lineSpacing: { '1': 'Single', '1.15': '1.15', '1.5': '1.5', '2': 'Double' },
  paragraphSpacing: { '0': 'None', 's': 'Small', 'm': 'Medium', 'l': 'Large' },
  paragraphSpacingRem: { '0': 0, s: 0.3, m: 0.6, l: 1.1 },
  defaultLineSpacing: '1.5',
  defaultParagraphSpacing: 'm',

  // The mark in front of bulleted list items (not checklists). Any short text works, e.g. '•'.
  bulletMarker: '–',

  // Font sizes (system font throughout).
  // Title > Heading > Subheading > body, each a clear step smaller.
  fontSizes: { title: '1.4rem', heading: '1.15rem', subheading: '1rem', body: '0.875rem' },
};
