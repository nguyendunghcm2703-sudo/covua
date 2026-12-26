// Bảng màu dùng chung cho chế độ 3D và 2D.
export const THEMES = {
  classic: {
    background: '#2a1c13', tableBase: '#4a2f1c', tableGrain: 'rgba(10,5,2,A)', slab: '#4a2a14',
    light: '#e8d0a5', dark: '#9b6545', boardGrain: 'rgba(90,50,20,A)', frame: '#3b1d08', label: '#e9cf9c',
    whitePiece: '#E8ECEF', blackPiece: '#D4AF37', trayBase: '#6a4424', trayGrain: 'rgba(10,5,2,A)',
    whiteMetalness: 1.0, blackMetalness: 1.0, whiteRoughness: 0.20, blackRoughness: 0.22,
    whiteEnvIntensity: 1.0, blackEnvIntensity: 1.05,
  },
  wood: {
    background: '#2b211a', tableBase: '#59402f', tableGrain: 'rgba(20,10,5,A)', slab: '#553824',
    light: '#e8ddc8', dark: '#74503f', boardGrain: 'rgba(75,42,22,A)', frame: '#493020', label: '#e8ddc8',
    whitePiece: '#E8ECEF', blackPiece: '#D4AF37', trayBase: '#684832', trayGrain: 'rgba(18,9,4,A)',
    whiteMetalness: 1.0, blackMetalness: 1.0, whiteRoughness: 0.20, blackRoughness: 0.22,
    whiteEnvIntensity: 1.0, blackEnvIntensity: 1.05,
  },
};

export const PAL = { ...THEMES.wood };
export let activeTheme = 'wood';

export function setPalette(theme) {
  activeTheme = theme === 'wood' ? 'wood' : 'classic';
  Object.assign(PAL, THEMES[activeTheme]);
  return activeTheme;
}
