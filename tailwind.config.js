import typography from '@tailwindcss/typography'

// Chat prose after DeepSeek Harness: full-strength body text, chip-style inline code.
// Colors follow the theme variables, so one config serves light and dark.
const chatProse = {
  css: {
    '--tw-prose-body': 'var(--text-primary)',
    '--tw-prose-headings': 'var(--text-primary)',
    '--tw-prose-lead': 'var(--text-secondary)',
    '--tw-prose-links': 'var(--accent)',
    '--tw-prose-bold': 'var(--text-primary)',
    '--tw-prose-counters': 'var(--text-secondary)',
    '--tw-prose-bullets': 'var(--text-muted)',
    '--tw-prose-hr': 'var(--border)',
    '--tw-prose-quotes': 'var(--text-secondary)',
    '--tw-prose-quote-borders': 'color-mix(in srgb, var(--accent) 50%, transparent)',
    '--tw-prose-captions': 'var(--text-secondary)',
    '--tw-prose-kbd': 'var(--text-primary)',
    '--tw-prose-code': 'var(--text-primary)',
    '--tw-prose-pre-code': 'var(--text-secondary)',
    '--tw-prose-pre-bg': 'var(--bg-elevated)',
    '--tw-prose-th-borders': 'var(--border)',
    '--tw-prose-td-borders': 'var(--border-subtle)',
    maxWidth: 'none',
    lineHeight: '1.8',
    textAutospace: 'normal',
    p: { marginTop: '0.75em', marginBottom: '0.75em' },
    'ul, ol': { marginTop: '0.5em', marginBottom: '0.75em' },
    li: { marginTop: '0.25em', marginBottom: '0.25em' },
    'li > p': { marginTop: '0.25em', marginBottom: '0.25em' },
    strong: { fontWeight: '600' },
    h1: { fontSize: '1.6em', fontWeight: '700', marginTop: '1.4em', marginBottom: '0.6em', lineHeight: '1.4' },
    h2: { fontSize: '1.4em', fontWeight: '700', marginTop: '1.5em', marginBottom: '0.6em', lineHeight: '1.45' },
    h3: { fontSize: '1.2em', fontWeight: '700', marginTop: '1.4em', marginBottom: '0.5em', lineHeight: '1.5' },
    h4: { fontSize: '1.05em', fontWeight: '700', marginTop: '1.2em', marginBottom: '0.4em' },
    code: {
      fontWeight: '400',
      fontSize: '0.88em',
      backgroundColor: 'var(--bg-surface)',
      borderRadius: '0.375rem',
      padding: '0.15em 0.4em',
      boxDecorationBreak: 'clone',
    },
    'pre code': { backgroundColor: 'transparent', padding: '0', borderRadius: '0' },
    'code::before': { content: 'none' },
    'code::after': { content: 'none' },
    'a code, strong code, h1 code, h2 code, h3 code, h4 code': { color: 'inherit' },
    blockquote: { fontStyle: 'normal', fontWeight: '400', borderInlineStartWidth: '2px' },
    'blockquote p:first-of-type::before': { content: 'none' },
    'blockquote p:last-of-type::after': { content: 'none' },
    hr: { marginTop: '1.5em', marginBottom: '1.5em' },
    table: { fontSize: '0.92em', marginTop: '0.75em', marginBottom: '0.75em' },
    'thead th': { fontWeight: '600' },
    img: { marginTop: '0.5rem', marginBottom: '0.5rem' },
  },
}

/** @type {import('tailwindcss').Config} */
export default {
  content: ['./index.html', './src/**/*.{ts,tsx}'],
  theme: {
    extend: {
      fontFamily: {
        sans: ['"Inter"', '-apple-system', 'BlinkMacSystemFont', '"PingFang SC"', '"Noto Sans SC"', 'ui-sans-serif', 'system-ui', 'sans-serif'],
        mono: ['"JetBrains Mono Variable"', '"JetBrains Mono"', '"SF Mono"', '"Fira Code"', 'ui-monospace', 'monospace'],
      },
      typography: {
        chat: chatProse,
      },
      // Endless animations move in steps of an eighth of a second, all at the same moment
      // (lib/animationBeat.ts). Smooth ones have the window drawn again 60 times a second for
      // as long as any agent works, which slower graphics cards cannot keep up with.
      animation: {
        spin: 'spin 1s steps(8) infinite',
        // For the icon of eight equal spokes, which an eighth of a turn leaves unchanged.
        'spin-spokes': 'spin 3s steps(24) infinite',
        pulse: 'pulse 2s steps(8) infinite',
      },
      colors: {
        base: 'var(--bg-base)',
        elevated: 'var(--bg-elevated)',
        surface: 'var(--bg-surface)',
        hover: 'var(--bg-hover)',
        primary: 'var(--text-primary)',
        secondary: 'var(--text-secondary)',
        muted: 'var(--text-muted)',
        border: 'color-mix(in srgb, var(--border) calc(<alpha-value> * 100%), transparent)',
        'border-subtle': 'color-mix(in srgb, var(--border-subtle) calc(<alpha-value> * 100%), transparent)',
        working: 'color-mix(in srgb, var(--working) calc(<alpha-value> * 100%), transparent)',
        approval: 'color-mix(in srgb, var(--approval) calc(<alpha-value> * 100%), transparent)',
        waiting: 'color-mix(in srgb, var(--waiting) calc(<alpha-value> * 100%), transparent)',
        danger: 'color-mix(in srgb, var(--danger) calc(<alpha-value> * 100%), transparent)',
        accent: 'color-mix(in srgb, var(--accent) calc(<alpha-value> * 100%), transparent)',
        'accent-foreground': 'var(--accent-foreground)',
        sidebar: 'var(--sidebar)',
        'sidebar-selected': 'var(--sidebar-selected)',
      },
    },
  },
  plugins: [typography],
}
