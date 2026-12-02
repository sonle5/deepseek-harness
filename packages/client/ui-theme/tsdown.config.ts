import { clientBundle } from '../tsdown.client.ts'

export default clientBundle(
  import.meta.dirname,
  ['lib/types/index.js'],
  {
    lib: {
      copy: [
        {
          from: 'src/styles/{brand-font.css,Plus-Jakarta-Sans-OFL.txt,Space-Grotesk-OFL.txt,Inter-OFL.txt,IBM-Plex-Serif-OFL.txt}',
          to: 'lib/styles',
        },
        {
          from: 'src/styles/{plus-jakarta-sans-*.woff2,space-grotesk-*.woff2,inter-*.woff2,ibm-plex-serif-*.woff2}',
          to: 'lib/styles',
        },
      ],
    },
  },
)
