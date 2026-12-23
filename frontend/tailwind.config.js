/** @type {import('tailwindcss').Config} */
export default {
  content: ['./index.html', './src/**/*.{ts,tsx}'],
  theme: {
    extend: {
      colors: {
        ink: {
          DEFAULT: '#0B1F18',
          soft: '#173A2E',
          muted: '#4B6158',
        },
        pine: {
          DEFAULT: '#0E5A43',
          dark: '#094434',
          light: '#18785B',
        },
        mint: {
          50: '#F2F9F4',
          100: '#E2F2E7',
          200: '#C6E7D1',
        },
        lime: {
          DEFAULT: '#D9F27C',
          dark: '#BBDD4E',
        },
        cream: {
          DEFAULT: '#F7F5EF',
          dark: '#EFEBE1',
        },
        sand: '#E8E2D5',
        coral: {
          DEFAULT: '#E8674C',
          soft: '#FBE7E2',
        },
        amber: {
          DEFAULT: '#F2B84B',
          soft: '#FDF1D8',
        },
        sky: {
          soft: '#E4F0F5',
        },
      },
      fontFamily: {
        sans: ['"Plus Jakarta Sans"', 'ui-sans-serif', 'system-ui', 'sans-serif'],
        display: ['Sora', '"Plus Jakarta Sans"', 'ui-sans-serif', 'sans-serif'],
        mono: ['"IBM Plex Mono"', 'ui-monospace', 'SFMono-Regular', 'monospace'],
      },
      boxShadow: {
        soft: '0 18px 50px -24px rgba(11, 31, 24, 0.28)',
        card: '0 2px 0 0 rgba(11, 31, 24, 0.04), 0 20px 50px -32px rgba(11, 31, 24, 0.4)',
        lift: '0 30px 70px -30px rgba(11, 31, 24, 0.45)',
      },
      borderRadius: {
        '4xl': '2rem',
        '5xl': '2.75rem',
      },
      keyframes: {
        'ping-slow': {
          '0%': { transform: 'scale(0.8)', opacity: '0.7' },
          '80%, 100%': { transform: 'scale(1.9)', opacity: '0' },
        },
        float: {
          '0%, 100%': { transform: 'translateY(0)' },
          '50%': { transform: 'translateY(-10px)' },
        },
        'fade-up': {
          '0%': { opacity: '0', transform: 'translateY(14px)' },
          '100%': { opacity: '1', transform: 'translateY(0)' },
        },
        'fade-in': {
          '0%': { opacity: '0' },
          '100%': { opacity: '1' },
        },
        shimmer: {
          '0%': { backgroundPosition: '-400px 0' },
          '100%': { backgroundPosition: '400px 0' },
        },
      },
      animation: {
        'ping-slow': 'ping-slow 2.8s cubic-bezier(0, 0, 0.2, 1) infinite',
        float: 'float 6s ease-in-out infinite',
        'fade-up': 'fade-up 0.55s cubic-bezier(0.22, 1, 0.36, 1) both',
        'fade-in': 'fade-in 0.4s ease-out both',
        shimmer: 'shimmer 1.4s linear infinite',
      },
    },
  },
  plugins: [],
};
