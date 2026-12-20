/** @type {import('tailwindcss').Config} */
export default {
  content: ['./index.html', './src/**/*.{js,ts,jsx,tsx}'],
  theme: {
    extend: {
      colors: {
        ink: {
          950: '#060707',
          900: '#0a0c0b',
          850: '#0e110f',
          800: '#121512',
          700: '#191d1a',
          600: '#232923',
          500: '#343c35',
          400: '#5d675f',
          300: '#8f9991',
          200: '#bdc5be',
          100: '#e7ebe7',
          50: '#f6f8f6',
        },
        accent: {
          300: '#8bf5b0',
          400: '#56e786',
          500: '#34d46b',
          600: '#22b356',
          700: '#1b8c45',
        },
        amber: {
          300: '#ffd48a',
          400: '#f6b94c',
          500: '#d99824',
        },
      },
      fontFamily: {
        sans: ['Inter', 'system-ui', '-apple-system', 'Segoe UI', 'sans-serif'],
        mono: ['JetBrains Mono', 'ui-monospace', 'SFMono-Regular', 'Menlo', 'monospace'],
      },
      boxShadow: {
        panel: '0 24px 60px -30px rgba(0, 0, 0, 0.9)',
        glow: '0 0 0 1px rgba(86, 231, 134, 0.25), 0 16px 50px -18px rgba(52, 212, 107, 0.35)',
      },
    },
  },
  plugins: [],
};
