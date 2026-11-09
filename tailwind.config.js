/** @type {import('tailwindcss').Config} */
export default {
  content: ['./index.html', './src/**/*.{ts,tsx}'],
  theme: {
    extend: {
      fontFamily: {
        mono: ['"JetBrains Mono"', '"SF Mono"', '"Fira Code"', 'monospace'],
      },
      colors: {
        base: 'var(--bg-base)',
        elevated: 'var(--bg-elevated)',
        surface: 'var(--bg-surface)',
        hover: 'var(--bg-hover)',
        primary: 'var(--text-primary)',
        secondary: 'var(--text-secondary)',
        muted: 'var(--text-muted)',
        border: 'var(--border)',
        'border-subtle': 'var(--border-subtle)',
        working: 'color-mix(in srgb, var(--working) calc(<alpha-value> * 100%), transparent)',
        approval: 'color-mix(in srgb, var(--approval) calc(<alpha-value> * 100%), transparent)',
        waiting: 'color-mix(in srgb, var(--waiting) calc(<alpha-value> * 100%), transparent)',
        danger: 'color-mix(in srgb, var(--danger) calc(<alpha-value> * 100%), transparent)',
        accent: 'color-mix(in srgb, var(--accent) calc(<alpha-value> * 100%), transparent)',
        'accent-foreground': 'var(--accent-foreground)',
        sidebar: 'var(--sidebar)',
      },
    },
  },
  plugins: [],
}
