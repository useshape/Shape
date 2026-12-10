import type { ThemeColors, BorderBeamColorVariant, BorderBeamSize } from './types';

export const colorPalettes = {
  colorful: {
    border: [
      { color: 'rgb(255, 50, 100)', pos: '33% -7.4%', size: '70px 40px' },
      { color: 'rgb(40, 140, 255)', pos: '12% -5%', size: '60px 35px' },
      { color: 'rgb(50, 200, 80)', pos: '2.1% 68.3%', size: '40px 70px' },
      { color: 'rgb(30, 185, 170)', pos: '2.1% 68.3%', size: '20px 35px' },
      { color: 'rgb(100, 70, 255)', pos: '74.4% 100%', size: '180px 32px' },
      { color: 'rgb(40, 140, 255)', pos: '55% 100%', size: '85px 26px' },
      { color: 'rgb(255, 120, 40)', pos: '93.9% 0%', size: '74px 32px' },
      { color: 'rgb(240, 50, 180)', pos: '100% 27.1%', size: '26px 42px' },
      { color: 'rgb(180, 40, 240)', pos: '100% 27.1%', size: '52px 48px' },
    ],
    spike: { primary: 'rgb(255, 60, 80)', secondary: 'rgba(40, 190, 180, 0.98)' },
    spikeLt: { primary: 'rgb(200, 30, 60)', secondary: 'rgb(20, 150, 140)' },
  },
  mono: {
    border: [
      { color: 'rgb(180, 180, 180)', pos: '33% -7.4%', size: '70px 40px' },
      { color: 'rgb(140, 140, 140)', pos: '12% -5%', size: '60px 35px' },
      { color: 'rgb(160, 160, 160)', pos: '2.1% 68.3%', size: '40px 70px' },
      { color: 'rgb(130, 130, 130)', pos: '2.1% 68.3%', size: '20px 35px' },
      { color: 'rgb(170, 170, 170)', pos: '74.4% 100%', size: '180px 32px' },
      { color: 'rgb(150, 150, 150)', pos: '55% 100%', size: '85px 26px' },
      { color: 'rgb(190, 190, 190)', pos: '93.9% 0%', size: '74px 32px' },
      { color: 'rgb(145, 145, 145)', pos: '100% 27.1%', size: '26px 42px' },
      { color: 'rgb(165, 165, 165)', pos: '100% 27.1%', size: '52px 48px' },
    ],
    spike: { primary: 'rgb(200, 200, 200)', secondary: 'rgb(170, 170, 170)' },
    spikeLt: { primary: 'rgb(80, 80, 80)', secondary: 'rgb(120, 120, 120)' },
  },
  ocean: {
    border: [
      { color: 'rgb(100, 80, 220)', pos: '33% -7.4%', size: '70px 40px' },
      { color: 'rgb(60, 120, 255)', pos: '12% -5%', size: '60px 35px' },
      { color: 'rgb(80, 100, 200)', pos: '2.1% 68.3%', size: '40px 70px' },
      { color: 'rgb(50, 140, 220)', pos: '2.1% 68.3%', size: '20px 35px' },
      { color: 'rgb(120, 80, 255)', pos: '74.4% 100%', size: '180px 32px' },
      { color: 'rgb(70, 130, 255)', pos: '55% 100%', size: '85px 26px' },
      { color: 'rgb(140, 100, 240)', pos: '93.9% 0%', size: '74px 32px' },
      { color: 'rgb(90, 110, 230)', pos: '100% 27.1%', size: '26px 42px' },
      { color: 'rgb(130, 70, 255)', pos: '100% 27.1%', size: '52px 48px' },
    ],
    spike: { primary: 'rgb(100, 120, 255)', secondary: 'rgba(130, 100, 220, 0.98)' },
    spikeLt: { primary: 'rgb(60, 60, 180)', secondary: 'rgb(80, 100, 200)' },
  },
  sunset: {
    border: [
      { color: 'rgb(255, 80, 50)', pos: '33% -7.4%', size: '70px 40px' },
      { color: 'rgb(255, 160, 40)', pos: '12% -5%', size: '60px 35px' },
      { color: 'rgb(255, 120, 60)', pos: '2.1% 68.3%', size: '40px 70px' },
      { color: 'rgb(255, 200, 50)', pos: '2.1% 68.3%', size: '20px 35px' },
      { color: 'rgb(255, 100, 80)', pos: '74.4% 100%', size: '180px 32px' },
      { color: 'rgb(255, 180, 60)', pos: '55% 100%', size: '85px 26px' },
      { color: 'rgb(255, 60, 60)', pos: '93.9% 0%', size: '74px 32px' },
      { color: 'rgb(255, 140, 50)', pos: '100% 27.1%', size: '26px 42px' },
      { color: 'rgb(255, 90, 70)', pos: '100% 27.1%', size: '52px 48px' },
    ],
    spike: { primary: 'rgb(255, 140, 80)', secondary: 'rgba(255, 100, 60, 0.98)' },
    spikeLt: { primary: 'rgb(200, 80, 40)', secondary: 'rgb(220, 120, 30)' },
  },
  forest: {
    border: [
      { color: 'rgb(46, 160, 90)', pos: '33% -7.4%', size: '70px 40px' },
      { color: 'rgb(30, 190, 120)', pos: '12% -5%', size: '60px 35px' },
      { color: 'rgb(70, 180, 70)', pos: '2.1% 68.3%', size: '40px 70px' },
      { color: 'rgb(20, 150, 130)', pos: '2.1% 68.3%', size: '20px 35px' },
      { color: 'rgb(90, 200, 80)', pos: '74.4% 100%', size: '180px 32px' },
      { color: 'rgb(40, 170, 110)', pos: '55% 100%', size: '85px 26px' },
      { color: 'rgb(120, 210, 70)', pos: '93.9% 0%', size: '74px 32px' },
      { color: 'rgb(35, 145, 100)', pos: '100% 27.1%', size: '26px 42px' },
      { color: 'rgb(60, 195, 140)', pos: '100% 27.1%', size: '52px 48px' },
    ],
    spike: { primary: 'rgb(46, 160, 90)', secondary: 'rgba(30, 190, 120,, 0.98)' },
    spikeLt: { primary: 'rgb(33, 115, 65)', secondary: 'rgb(22, 137, 86)' },
  },
  candy: {
    border: [
      { color: 'rgb(240, 70, 170)', pos: '33% -7.4%', size: '70px 40px' },
      { color: 'rgb(255, 90, 140)', pos: '12% -5%', size: '60px 35px' },
      { color: 'rgb(215, 60, 200)', pos: '2.1% 68.3%', size: '40px 70px' },
      { color: 'rgb(255, 110, 180)', pos: '2.1% 68.3%', size: '20px 35px' },
      { color: 'rgb(200, 80, 240)', pos: '74.4% 100%', size: '180px 32px' },
      { color: 'rgb(250, 60, 150)', pos: '55% 100%', size: '85px 26px' },
      { color: 'rgb(230, 120, 220)', pos: '93.9% 0%', size: '74px 32px' },
      { color: 'rgb(245, 85, 165)', pos: '100% 27.1%', size: '26px 42px' },
      { color: 'rgb(210, 70, 230)', pos: '100% 27.1%', size: '52px 48px' },
    ],
    spike: { primary: 'rgb(240, 70, 170)', secondary: 'rgba(255, 90, 140,, 0.98)' },
    spikeLt: { primary: 'rgb(173, 50, 122)', secondary: 'rgb(184, 65, 101)' },
  },
  ice: {
    border: [
      { color: 'rgb(90, 200, 240)', pos: '33% -7.4%', size: '70px 40px' },
      { color: 'rgb(60, 175, 230)', pos: '12% -5%', size: '60px 35px' },
      { color: 'rgb(130, 220, 250)', pos: '2.1% 68.3%', size: '40px 70px' },
      { color: 'rgb(70, 190, 215)', pos: '2.1% 68.3%', size: '20px 35px' },
      { color: 'rgb(110, 210, 255)', pos: '74.4% 100%', size: '180px 32px' },
      { color: 'rgb(50, 165, 220)', pos: '55% 100%', size: '85px 26px' },
      { color: 'rgb(150, 230, 250)', pos: '93.9% 0%', size: '74px 32px' },
      { color: 'rgb(85, 195, 235)', pos: '100% 27.1%', size: '26px 42px' },
      { color: 'rgb(65, 180, 245)', pos: '100% 27.1%', size: '52px 48px' },
    ],
    spike: { primary: 'rgb(90, 200, 240)', secondary: 'rgba(60, 175, 230,, 0.98)' },
    spikeLt: { primary: 'rgb(65, 144, 173)', secondary: 'rgb(43, 126, 166)' },
  },
  gold: {
    border: [
      { color: 'rgb(240, 190, 60)', pos: '33% -7.4%', size: '70px 40px' },
      { color: 'rgb(255, 210, 90)', pos: '12% -5%', size: '60px 35px' },
      { color: 'rgb(225, 165, 40)', pos: '2.1% 68.3%', size: '40px 70px' },
      { color: 'rgb(250, 200, 70)', pos: '2.1% 68.3%', size: '20px 35px' },
      { color: 'rgb(255, 225, 120)', pos: '74.4% 100%', size: '180px 32px' },
      { color: 'rgb(230, 175, 50)', pos: '55% 100%', size: '85px 26px' },
      { color: 'rgb(245, 205, 85)', pos: '93.9% 0%', size: '74px 32px' },
      { color: 'rgb(215, 155, 35)', pos: '100% 27.1%', size: '26px 42px' },
      { color: 'rgb(255, 215, 100)', pos: '100% 27.1%', size: '52px 48px' },
    ],
    spike: { primary: 'rgb(240, 190, 60)', secondary: 'rgba(255, 210, 90,, 0.98)' },
    spikeLt: { primary: 'rgb(173, 137, 43)', secondary: 'rgb(184, 151, 65)' },
  },
};

/**
 * Small size color palettes (compact gradients for button-sized elements)
 */
export const smallColorPalettes = {
  colorful: {
    border: [
      { color: 'rgb(50, 200, 80)', pos: '2% 68%', size: '9px 18px' },
      { color: 'rgb(30, 185, 170)', pos: '2% 68%', size: '4px 8px' },
      { color: 'rgb(255, 120, 40)', pos: '72% -3%', size: '59px 9px' },
      { color: 'rgb(100, 70, 255)', pos: '74% 100%', size: '42px 7px' },
      { color: 'rgb(240, 50, 180)', pos: '100% 27%', size: '10px 17px' },
      { color: 'rgb(180, 40, 240)', pos: '100% 27%', size: '10px 18px' },
      { color: 'rgb(40, 140, 255)', pos: '100% 27%', size: '5px 10px' },
      { color: 'rgb(255, 50, 100)', pos: '100% 27%', size: '11px 12px' },
    ],
    inner: [
      { color: 'rgba(50, 200, 80, 0.5)', pos: '2% 68%', size: '9px 18px' },
      { color: 'rgba(30, 185, 170, 0.45)', pos: '2% 68%', size: '4px 8px' },
      { color: 'rgba(255, 120, 40, 0.35)', pos: '72% -3%', size: '59px 9px' },
      { color: 'rgba(100, 70, 255, 0.35)', pos: '74% 100%', size: '42px 7px' },
      { color: 'rgba(240, 50, 180, 0.3)', pos: '100% 27%', size: '10px 17px' },
      { color: 'rgba(180, 40, 240, 0.4)', pos: '100% 27%', size: '10px 18px' },
      { color: 'rgba(40, 140, 255, 0.3)', pos: '100% 27%', size: '5px 10px' },
      { color: 'rgba(255, 50, 100, 0.3)', pos: '100% 27%', size: '11px 12px' },
    ],
  },
  mono: {
    border: [
      { color: 'rgb(160, 160, 160)', pos: '2% 68%', size: '9px 18px' },
      { color: 'rgb(140, 140, 140)', pos: '2% 68%', size: '4px 8px' },
      { color: 'rgb(180, 180, 180)', pos: '72% -3%', size: '59px 9px' },
      { color: 'rgb(150, 150, 150)', pos: '74% 100%', size: '42px 7px' },
      { color: 'rgb(170, 170, 170)', pos: '100% 27%', size: '10px 17px' },
      { color: 'rgb(155, 155, 155)', pos: '100% 27%', size: '10px 18px' },
      { color: 'rgb(145, 145, 145)', pos: '100% 27%', size: '5px 10px' },
      { color: 'rgb(165, 165, 165)', pos: '100% 27%', size: '11px 12px' },
    ],
    inner: [
      { color: 'rgba(160, 160, 160, 0.25)', pos: '2% 68%', size: '9px 18px' },
      { color: 'rgba(140, 140, 140, 0.22)', pos: '2% 68%', size: '4px 8px' },
      { color: 'rgba(180, 180, 180, 0.17)', pos: '72% -3%', size: '59px 9px' },
      { color: 'rgba(150, 150, 150, 0.17)', pos: '74% 100%', size: '42px 7px' },
      { color: 'rgba(170, 170, 170, 0.15)', pos: '100% 27%', size: '10px 17px' },
      { color: 'rgba(155, 155, 155, 0.20)', pos: '100% 27%', size: '10px 18px' },
      { color: 'rgba(145, 145, 145, 0.15)', pos: '100% 27%', size: '5px 10px' },
      { color: 'rgba(165, 165, 165, 0.15)', pos: '100% 27%', size: '11px 12px' },
    ],
  },
  ocean: {
    border: [
      { color: 'rgb(60, 140, 200)', pos: '2% 68%', size: '9px 18px' },
      { color: 'rgb(50, 120, 180)', pos: '2% 68%', size: '4px 8px' },
      { color: 'rgb(100, 80, 220)', pos: '72% -3%', size: '59px 9px' },
      { color: 'rgb(80, 100, 255)', pos: '74% 100%', size: '42px 7px' },
      { color: 'rgb(120, 70, 240)', pos: '100% 27%', size: '10px 17px' },
      { color: 'rgb(90, 80, 220)', pos: '100% 27%', size: '10px 18px' },
      { color: 'rgb(70, 110, 255)', pos: '100% 27%', size: '5px 10px' },
      { color: 'rgb(110, 90, 230)', pos: '100% 27%', size: '11px 12px' },
    ],
    inner: [
      { color: 'rgba(60, 140, 200, 0.5)', pos: '2% 68%', size: '9px 18px' },
      { color: 'rgba(50, 120, 180, 0.45)', pos: '2% 68%', size: '4px 8px' },
      { color: 'rgba(100, 80, 220, 0.35)', pos: '72% -3%', size: '59px 9px' },
      { color: 'rgba(80, 100, 255, 0.35)', pos: '74% 100%', size: '42px 7px' },
      { color: 'rgba(120, 70, 240, 0.3)', pos: '100% 27%', size: '10px 17px' },
      { color: 'rgba(90, 80, 220, 0.4)', pos: '100% 27%', size: '10px 18px' },
      { color: 'rgba(70, 110, 255, 0.3)', pos: '100% 27%', size: '5px 10px' },
      { color: 'rgba(110, 90, 230, 0.3)', pos: '100% 27%', size: '11px 12px' },
    ],
  },
  sunset: {
    border: [
      { color: 'rgb(255, 180, 50)', pos: '2% 68%', size: '9px 18px' },
      { color: 'rgb(255, 150, 40)', pos: '2% 68%', size: '4px 8px' },
      { color: 'rgb(255, 80, 60)', pos: '72% -3%', size: '59px 9px' },
      { color: 'rgb(255, 100, 80)', pos: '74% 100%', size: '42px 7px' },
      { color: 'rgb(255, 60, 80)', pos: '100% 27%', size: '10px 17px' },
      { color: 'rgb(255, 120, 60)', pos: '100% 27%', size: '10px 18px' },
      { color: 'rgb(255, 200, 50)', pos: '100% 27%', size: '5px 10px' },
      { color: 'rgb(255, 90, 70)', pos: '100% 27%', size: '11px 12px' },
    ],
    inner: [
      { color: 'rgba(255, 180, 50, 0.5)', pos: '2% 68%', size: '9px 18px' },
      { color: 'rgba(255, 150, 40, 0.45)', pos: '2% 68%', size: '4px 8px' },
      { color: 'rgba(255, 80, 60, 0.35)', pos: '72% -3%', size: '59px 9px' },
      { color: 'rgba(255, 100, 80, 0.35)', pos: '74% 100%', size: '42px 7px' },
      { color: 'rgba(255, 60, 80, 0.3)', pos: '100% 27%', size: '10px 17px' },
      { color: 'rgba(255, 120, 60, 0.4)', pos: '100% 27%', size: '10px 18px' },
      { color: 'rgba(255, 200, 50, 0.3)', pos: '100% 27%', size: '5px 10px' },
      { color: 'rgba(255, 90, 70, 0.3)', pos: '100% 27%', size: '11px 12px' },
    ],
  },
  forest: {
    border: [
      { color: 'rgb(46, 160, 90)', pos: '2% 68%', size: '9px 18px' },
      { color: 'rgb(30, 190, 120)', pos: '2% 68%', size: '4px 8px' },
      { color: 'rgb(70, 180, 70)', pos: '72% -3%', size: '59px 9px' },
      { color: 'rgb(20, 150, 130)', pos: '74% 100%', size: '42px 7px' },
      { color: 'rgb(90, 200, 80)', pos: '100% 27%', size: '10px 17px' },
      { color: 'rgb(40, 170, 110)', pos: '100% 27%', size: '10px 18px' },
      { color: 'rgb(120, 210, 70)', pos: '100% 27%', size: '5px 10px' },
      { color: 'rgb(35, 145, 100)', pos: '100% 27%', size: '11px 12px' },
    ],
    inner: [
      { color: 'rgba(60, 195, 140,, 0.5)', pos: '2% 68%', size: '9px 18px' },
      { color: 'rgba(46, 160, 90,, 0.45)', pos: '2% 68%', size: '4px 8px' },
      { color: 'rgba(30, 190, 120,, 0.35)', pos: '72% -3%', size: '59px 9px' },
      { color: 'rgba(70, 180, 70,, 0.35)', pos: '74% 100%', size: '42px 7px' },
      { color: 'rgba(20, 150, 130,, 0.3)', pos: '100% 27%', size: '10px 17px' },
      { color: 'rgba(90, 200, 80,, 0.4)', pos: '100% 27%', size: '10px 18px' },
      { color: 'rgba(40, 170, 110,, 0.3)', pos: '100% 27%', size: '5px 10px' },
      { color: 'rgba(120, 210, 70,, 0.3)', pos: '100% 27%', size: '11px 12px' },
    ],
  },
  candy: {
    border: [
      { color: 'rgb(240, 70, 170)', pos: '2% 68%', size: '9px 18px' },
      { color: 'rgb(255, 90, 140)', pos: '2% 68%', size: '4px 8px' },
      { color: 'rgb(215, 60, 200)', pos: '72% -3%', size: '59px 9px' },
      { color: 'rgb(255, 110, 180)', pos: '74% 100%', size: '42px 7px' },
      { color: 'rgb(200, 80, 240)', pos: '100% 27%', size: '10px 17px' },
      { color: 'rgb(250, 60, 150)', pos: '100% 27%', size: '10px 18px' },
      { color: 'rgb(230, 120, 220)', pos: '100% 27%', size: '5px 10px' },
      { color: 'rgb(245, 85, 165)', pos: '100% 27%', size: '11px 12px' },
    ],
    inner: [
      { color: 'rgba(210, 70, 230,, 0.5)', pos: '2% 68%', size: '9px 18px' },
      { color: 'rgba(240, 70, 170,, 0.45)', pos: '2% 68%', size: '4px 8px' },
      { color: 'rgba(255, 90, 140,, 0.35)', pos: '72% -3%', size: '59px 9px' },
      { color: 'rgba(215, 60, 200,, 0.35)', pos: '74% 100%', size: '42px 7px' },
      { color: 'rgba(255, 110, 180,, 0.3)', pos: '100% 27%', size: '10px 17px' },
      { color: 'rgba(200, 80, 240,, 0.4)', pos: '100% 27%', size: '10px 18px' },
      { color: 'rgba(250, 60, 150,, 0.3)', pos: '100% 27%', size: '5px 10px' },
      { color: 'rgba(230, 120, 220,, 0.3)', pos: '100% 27%', size: '11px 12px' },
    ],
  },
  ice: {
    border: [
      { color: 'rgb(90, 200, 240)', pos: '2% 68%', size: '9px 18px' },
      { color: 'rgb(60, 175, 230)', pos: '2% 68%', size: '4px 8px' },
      { color: 'rgb(130, 220, 250)', pos: '72% -3%', size: '59px 9px' },
      { color: 'rgb(70, 190, 215)', pos: '74% 100%', size: '42px 7px' },
      { color: 'rgb(110, 210, 255)', pos: '100% 27%', size: '10px 17px' },
      { color: 'rgb(50, 165, 220)', pos: '100% 27%', size: '10px 18px' },
      { color: 'rgb(150, 230, 250)', pos: '100% 27%', size: '5px 10px' },
      { color: 'rgb(85, 195, 235)', pos: '100% 27%', size: '11px 12px' },
    ],
    inner: [
      { color: 'rgba(65, 180, 245,, 0.5)', pos: '2% 68%', size: '9px 18px' },
      { color: 'rgba(90, 200, 240,, 0.45)', pos: '2% 68%', size: '4px 8px' },
      { color: 'rgba(60, 175, 230,, 0.35)', pos: '72% -3%', size: '59px 9px' },
      { color: 'rgba(130, 220, 250,, 0.35)', pos: '74% 100%', size: '42px 7px' },
      { color: 'rgba(70, 190, 215,, 0.3)', pos: '100% 27%', size: '10px 17px' },
      { color: 'rgba(110, 210, 255,, 0.4)', pos: '100% 27%', size: '10px 18px' },
      { color: 'rgba(50, 165, 220,, 0.3)', pos: '100% 27%', size: '5px 10px' },
      { color: 'rgba(150, 230, 250,, 0.3)', pos: '100% 27%', size: '11px 12px' },
    ],
  },
  gold: {
    border: [
      { color: 'rgb(240, 190, 60)', pos: '2% 68%', size: '9px 18px' },
      { color: 'rgb(255, 210, 90)', pos: '2% 68%', size: '4px 8px' },
      { color: 'rgb(225, 165, 40)', pos: '72% -3%', size: '59px 9px' },
      { color: 'rgb(250, 200, 70)', pos: '74% 100%', size: '42px 7px' },
      { color: 'rgb(255, 225, 120)', pos: '100% 27%', size: '10px 17px' },
      { color: 'rgb(230, 175, 50)', pos: '100% 27%', size: '10px 18px' },
      { color: 'rgb(245, 205, 85)', pos: '100% 27%', size: '5px 10px' },
      { color: 'rgb(215, 155, 35)', pos: '100% 27%', size: '11px 12px' },
    ],
    inner: [
      { color: 'rgba(255, 215, 100,, 0.5)', pos: '2% 68%', size: '9px 18px' },
      { color: 'rgba(240, 190, 60,, 0.45)', pos: '2% 68%', size: '4px 8px' },
      { color: 'rgba(255, 210, 90,, 0.35)', pos: '72% -3%', size: '59px 9px' },
      { color: 'rgba(225, 165, 40,, 0.35)', pos: '74% 100%', size: '42px 7px' },
      { color: 'rgba(250, 200, 70,, 0.3)', pos: '100% 27%', size: '10px 17px' },
      { color: 'rgba(255, 225, 120,, 0.4)', pos: '100% 27%', size: '10px 18px' },
      { color: 'rgba(230, 175, 50,, 0.3)', pos: '100% 27%', size: '5px 10px' },
      { color: 'rgba(245, 205, 85,, 0.3)', pos: '100% 27%', size: '11px 12px' },
    ],
  },
};

export function getSmallColorGradients(colorVariant: BorderBeamColorVariant): string {
  const palette = smallColorPalettes[colorVariant];
  return palette.border
    .map(c => `radial-gradient(ellipse ${c.size} at ${c.pos}, ${c.color}, transparent)`)
    .join(',\n    ');
}

export function getSmallInnerGradients(colorVariant: BorderBeamColorVariant): string {
  const palette = smallColorPalettes[colorVariant];
  return palette.inner
    .map(c => `radial-gradient(ellipse ${c.size} at ${c.pos}, ${c.color}, transparent)`)
    .join(',\n    ');
}

/** Round the stretched edge streaks into one circle so they sit in the stroke. */
export function integratedGlowSize(size: string): string {
  const [rawW, rawH] = size.split(" ").map((part) => parseFloat(part));
  const w = Number.isFinite(rawW) ? rawW : 48;
  const h = Number.isFinite(rawH) ? rawH : w;
  const radius = Math.round(Math.max((w + h) / 2, 200) * 2.0);
  return `${radius}px ${radius}px`;
}

/** Same RGB at alpha 0. Fading to the `transparent` keyword passes through black. */
export function alphaZero(color: string): string {
  const match = color.match(/rgba?\(\s*([\d.]+)\s*,\s*([\d.]+)\s*,\s*([\d.]+)/);
  if (!match) return "rgb(255 255 255 / 0)";
  return `rgb(${match[1]} ${match[2]} ${match[3]} / 0)`;
}

export function glowRadial(size: string, pos: string, color: string): string {
  const clear = alphaZero(color);
  return `radial-gradient(ellipse ${size} at ${pos} in oklch, ${color} 0%, ${color} 38%, ${clear} 100%)`;
}

export function getColorGradients(colorVariant: BorderBeamColorVariant): string {
  const palette = colorPalettes[colorVariant];
  return palette.border
    .map(c => glowRadial(integratedGlowSize(c.size), c.pos, c.color))
    .join(',\n    ');
}

export function getInnerGradients(colorVariant: BorderBeamColorVariant): string {
  const palette = colorPalettes[colorVariant];
  const baseOpacity = colorVariant === 'mono' ? 0.225 : 0.25;
  return palette.border
    .map(c => {
      const rgba = c.color.replace('rgb(', 'rgba(').replace(')', `, ${baseOpacity})`);
      return glowRadial(integratedGlowSize(c.size), c.pos, rgba);
    })
    .join(',\n    ');
}

export function getSpikeColors(colorVariant: BorderBeamColorVariant, isDark: boolean) {
  const palette = colorPalettes[colorVariant];
  return isDark ? palette.spike : palette.spikeLt;
}

export const lineColorPalettes = {
  colorful: {
    dark: [
      { color: 'rgb(255, 50, 100)', sizeW: 36, sizeH: 36, offsetX: 0, offsetY: 2 },
      { color: 'rgb(40, 180, 220)', sizeW: 30, sizeH: 32, offsetX: 39, offsetY: 0 },
      { color: 'rgb(50, 200, 80)', sizeW: 33, sizeH: 28, offsetX: -36, offsetY: 2 },
      { color: 'rgb(180, 40, 240)', sizeW: 29, sizeH: 34, offsetX: -54, offsetY: 0 },
      { color: 'rgb(255, 160, 30)', sizeW: 27, sizeH: 30, offsetX: 51, offsetY: -1 },
      { color: 'rgb(100, 70, 255)', sizeW: 36, sizeH: 24, offsetX: 21, offsetY: 1 },
      { color: 'rgb(40, 140, 255)', sizeW: 30, sizeH: 22, offsetX: -21, offsetY: 0 },
      { color: 'rgb(240, 50, 180)', sizeW: 25, sizeH: 28, offsetX: 66, offsetY: 1 },
      { color: 'rgb(30, 185, 170)', sizeW: 23, sizeH: 30, offsetX: -66, offsetY: -1 },
    ],
    light: [
      { color: 'rgb(255, 50, 100)', sizeW: 45, sizeH: 36, offsetX: 0, offsetY: 2 },
      { color: 'rgb(40, 140, 255)', sizeW: 35, sizeH: 32, offsetX: 65, offsetY: 0 },
      { color: 'rgb(50, 200, 80)', sizeW: 40, sizeH: 28, offsetX: -60, offsetY: 2 },
      { color: 'rgb(180, 40, 240)', sizeW: 35, sizeH: 34, offsetX: -90, offsetY: 0 },
      { color: 'rgb(30, 185, 170)', sizeW: 38, sizeH: 30, offsetX: 85, offsetY: -1 },
      { color: 'rgb(100, 70, 255)', sizeW: 50, sizeH: 24, offsetX: 35, offsetY: 1 },
      { color: 'rgb(40, 140, 255)', sizeW: 40, sizeH: 22, offsetX: -35, offsetY: 0 },
      { color: 'rgb(255, 120, 40)', sizeW: 35, sizeH: 28, offsetX: 110, offsetY: 1 },
      { color: 'rgb(240, 50, 180)', sizeW: 30, sizeH: 30, offsetX: -110, offsetY: -1 },
    ],
  },
  mono: {
    dark: [
      { color: 'rgb(200, 200, 200)', sizeW: 36, sizeH: 36, offsetX: 0, offsetY: 2 },
      { color: 'rgb(170, 170, 170)', sizeW: 30, sizeH: 32, offsetX: 39, offsetY: 0 },
      { color: 'rgb(155, 155, 155)', sizeW: 33, sizeH: 28, offsetX: -36, offsetY: 2 },
      { color: 'rgb(185, 185, 185)', sizeW: 29, sizeH: 34, offsetX: -54, offsetY: 0 },
      { color: 'rgb(165, 165, 165)', sizeW: 27, sizeH: 30, offsetX: 51, offsetY: -1 },
      { color: 'rgb(180, 180, 180)', sizeW: 36, sizeH: 24, offsetX: 21, offsetY: 1 },
      { color: 'rgb(160, 160, 160)', sizeW: 30, sizeH: 22, offsetX: -21, offsetY: 0 },
      { color: 'rgb(175, 175, 175)', sizeW: 25, sizeH: 28, offsetX: 66, offsetY: 1 },
      { color: 'rgb(190, 190, 190)', sizeW: 23, sizeH: 30, offsetX: -66, offsetY: -1 },
    ],
    light: [
      { color: 'rgb(100, 100, 100)', sizeW: 45, sizeH: 36, offsetX: 0, offsetY: 2 },
      { color: 'rgb(80, 80, 80)', sizeW: 35, sizeH: 32, offsetX: 65, offsetY: 0 },
      { color: 'rgb(90, 90, 90)', sizeW: 40, sizeH: 28, offsetX: -60, offsetY: 2 },
      { color: 'rgb(70, 70, 70)', sizeW: 35, sizeH: 34, offsetX: -90, offsetY: 0 },
      { color: 'rgb(85, 85, 85)', sizeW: 38, sizeH: 30, offsetX: 85, offsetY: -1 },
      { color: 'rgb(95, 95, 95)', sizeW: 50, sizeH: 24, offsetX: 35, offsetY: 1 },
      { color: 'rgb(75, 75, 75)', sizeW: 40, sizeH: 22, offsetX: -35, offsetY: 0 },
      { color: 'rgb(105, 105, 105)', sizeW: 35, sizeH: 28, offsetX: 110, offsetY: 1 },
      { color: 'rgb(65, 65, 65)', sizeW: 30, sizeH: 30, offsetX: -110, offsetY: -1 },
    ],
  },
  ocean: {
    dark: [
      { color: 'rgb(100, 80, 220)', sizeW: 36, sizeH: 36, offsetX: 0, offsetY: 2 },
      { color: 'rgb(60, 120, 255)', sizeW: 30, sizeH: 32, offsetX: 39, offsetY: 0 },
      { color: 'rgb(80, 100, 200)', sizeW: 33, sizeH: 28, offsetX: -36, offsetY: 2 },
      { color: 'rgb(130, 70, 255)', sizeW: 29, sizeH: 34, offsetX: -54, offsetY: 0 },
      { color: 'rgb(70, 130, 255)', sizeW: 27, sizeH: 30, offsetX: 51, offsetY: -1 },
      { color: 'rgb(120, 80, 255)', sizeW: 36, sizeH: 24, offsetX: 21, offsetY: 1 },
      { color: 'rgb(90, 110, 230)', sizeW: 30, sizeH: 22, offsetX: -21, offsetY: 0 },
      { color: 'rgb(110, 90, 240)', sizeW: 25, sizeH: 28, offsetX: 66, offsetY: 1 },
      { color: 'rgb(140, 100, 255)', sizeW: 23, sizeH: 30, offsetX: -66, offsetY: -1 },
    ],
    light: [
      { color: 'rgb(80, 60, 200)', sizeW: 45, sizeH: 36, offsetX: 0, offsetY: 2 },
      { color: 'rgb(50, 100, 220)', sizeW: 35, sizeH: 32, offsetX: 65, offsetY: 0 },
      { color: 'rgb(70, 90, 190)', sizeW: 40, sizeH: 28, offsetX: -60, offsetY: 2 },
      { color: 'rgb(110, 60, 220)', sizeW: 35, sizeH: 34, offsetX: -90, offsetY: 0 },
      { color: 'rgb(60, 110, 230)', sizeW: 38, sizeH: 30, offsetX: 85, offsetY: -1 },
      { color: 'rgb(100, 70, 240)', sizeW: 50, sizeH: 24, offsetX: 35, offsetY: 1 },
      { color: 'rgb(80, 100, 210)', sizeW: 40, sizeH: 22, offsetX: -35, offsetY: 0 },
      { color: 'rgb(90, 80, 225)', sizeW: 35, sizeH: 28, offsetX: 110, offsetY: 1 },
      { color: 'rgb(120, 90, 245)', sizeW: 30, sizeH: 30, offsetX: -110, offsetY: -1 },
    ],
  },
  sunset: {
    dark: [
      { color: 'rgb(255, 100, 60)', sizeW: 36, sizeH: 36, offsetX: 0, offsetY: 2 },
      { color: 'rgb(255, 180, 50)', sizeW: 30, sizeH: 32, offsetX: 39, offsetY: 0 },
      { color: 'rgb(255, 140, 70)', sizeW: 33, sizeH: 28, offsetX: -36, offsetY: 2 },
      { color: 'rgb(255, 80, 80)', sizeW: 29, sizeH: 34, offsetX: -54, offsetY: 0 },
      { color: 'rgb(255, 200, 60)', sizeW: 27, sizeH: 30, offsetX: 51, offsetY: -1 },
      { color: 'rgb(255, 120, 50)', sizeW: 36, sizeH: 24, offsetX: 21, offsetY: 1 },
      { color: 'rgb(255, 160, 80)', sizeW: 30, sizeH: 22, offsetX: -21, offsetY: 0 },
      { color: 'rgb(255, 90, 60)', sizeW: 25, sizeH: 28, offsetX: 66, offsetY: 1 },
      { color: 'rgb(255, 70, 70)', sizeW: 23, sizeH: 30, offsetX: -66, offsetY: -1 },
    ],
    light: [
      { color: 'rgb(220, 80, 40)', sizeW: 45, sizeH: 36, offsetX: 0, offsetY: 2 },
      { color: 'rgb(230, 150, 30)', sizeW: 35, sizeH: 32, offsetX: 65, offsetY: 0 },
      { color: 'rgb(210, 110, 50)', sizeW: 40, sizeH: 28, offsetX: -60, offsetY: 2 },
      { color: 'rgb(200, 60, 60)', sizeW: 35, sizeH: 34, offsetX: -90, offsetY: 0 },
      { color: 'rgb(220, 170, 40)', sizeW: 38, sizeH: 30, offsetX: 85, offsetY: -1 },
      { color: 'rgb(210, 100, 30)', sizeW: 50, sizeH: 24, offsetX: 35, offsetY: 1 },
      { color: 'rgb(230, 130, 60)', sizeW: 40, sizeH: 22, offsetX: -35, offsetY: 0 },
      { color: 'rgb(190, 70, 50)', sizeW: 35, sizeH: 28, offsetX: 110, offsetY: 1 },
      { color: 'rgb(180, 50, 50)', sizeW: 30, sizeH: 30, offsetX: -110, offsetY: -1 },
    ],
  },
  forest: {
    dark: [
      { color: 'rgb(46, 160, 90)', sizeW: 36, sizeH: 36, offsetX: 0, offsetY: 2 },
      { color: 'rgb(30, 190, 120)', sizeW: 30, sizeH: 32, offsetX: 39, offsetY: 0 },
      { color: 'rgb(70, 180, 70)', sizeW: 33, sizeH: 28, offsetX: -36, offsetY: 2 },
      { color: 'rgb(20, 150, 130)', sizeW: 29, sizeH: 34, offsetX: -54, offsetY: 0 },
      { color: 'rgb(90, 200, 80)', sizeW: 27, sizeH: 30, offsetX: 51, offsetY: -1 },
      { color: 'rgb(40, 170, 110)', sizeW: 36, sizeH: 24, offsetX: 21, offsetY: 1 },
      { color: 'rgb(120, 210, 70)', sizeW: 30, sizeH: 22, offsetX: -21, offsetY: 0 },
      { color: 'rgb(35, 145, 100)', sizeW: 25, sizeH: 28, offsetX: 66, offsetY: 1 },
      { color: 'rgb(60, 195, 140)', sizeW: 23, sizeH: 30, offsetX: -66, offsetY: -1 },
    ],
    light: [
      { color: 'rgb(33, 115, 65)', sizeW: 45, sizeH: 36, offsetX: 0, offsetY: 2 },
      { color: 'rgb(22, 137, 86)', sizeW: 35, sizeH: 32, offsetX: 65, offsetY: 0 },
      { color: 'rgb(50, 130, 50)', sizeW: 40, sizeH: 28, offsetX: -60, offsetY: 2 },
      { color: 'rgb(14, 108, 94)', sizeW: 35, sizeH: 34, offsetX: -90, offsetY: 0 },
      { color: 'rgb(65, 144, 58)', sizeW: 38, sizeH: 30, offsetX: 85, offsetY: -1 },
      { color: 'rgb(29, 122, 79)', sizeW: 50, sizeH: 24, offsetX: 35, offsetY: 1 },
      { color: 'rgb(86, 151, 50)', sizeW: 40, sizeH: 22, offsetX: -35, offsetY: 0 },
      { color: 'rgb(25, 104, 72)', sizeW: 35, sizeH: 28, offsetX: 110, offsetY: 1 },
      { color: 'rgb(43, 140, 101)', sizeW: 30, sizeH: 30, offsetX: -110, offsetY: -1 },
    ],
  },
  candy: {
    dark: [
      { color: 'rgb(240, 70, 170)', sizeW: 36, sizeH: 36, offsetX: 0, offsetY: 2 },
      { color: 'rgb(255, 90, 140)', sizeW: 30, sizeH: 32, offsetX: 39, offsetY: 0 },
      { color: 'rgb(215, 60, 200)', sizeW: 33, sizeH: 28, offsetX: -36, offsetY: 2 },
      { color: 'rgb(255, 110, 180)', sizeW: 29, sizeH: 34, offsetX: -54, offsetY: 0 },
      { color: 'rgb(200, 80, 240)', sizeW: 27, sizeH: 30, offsetX: 51, offsetY: -1 },
      { color: 'rgb(250, 60, 150)', sizeW: 36, sizeH: 24, offsetX: 21, offsetY: 1 },
      { color: 'rgb(230, 120, 220)', sizeW: 30, sizeH: 22, offsetX: -21, offsetY: 0 },
      { color: 'rgb(245, 85, 165)', sizeW: 25, sizeH: 28, offsetX: 66, offsetY: 1 },
      { color: 'rgb(210, 70, 230)', sizeW: 23, sizeH: 30, offsetX: -66, offsetY: -1 },
    ],
    light: [
      { color: 'rgb(173, 50, 122)', sizeW: 45, sizeH: 36, offsetX: 0, offsetY: 2 },
      { color: 'rgb(184, 65, 101)', sizeW: 35, sizeH: 32, offsetX: 65, offsetY: 0 },
      { color: 'rgb(155, 43, 144)', sizeW: 40, sizeH: 28, offsetX: -60, offsetY: 2 },
      { color: 'rgb(184, 79, 130)', sizeW: 35, sizeH: 34, offsetX: -90, offsetY: 0 },
      { color: 'rgb(144, 58, 173)', sizeW: 38, sizeH: 30, offsetX: 85, offsetY: -1 },
      { color: 'rgb(180, 43, 108)', sizeW: 50, sizeH: 24, offsetX: 35, offsetY: 1 },
      { color: 'rgb(166, 86, 158)', sizeW: 40, sizeH: 22, offsetX: -35, offsetY: 0 },
      { color: 'rgb(176, 61, 119)', sizeW: 35, sizeH: 28, offsetX: 110, offsetY: 1 },
      { color: 'rgb(151, 50, 166)', sizeW: 30, sizeH: 30, offsetX: -110, offsetY: -1 },
    ],
  },
  ice: {
    dark: [
      { color: 'rgb(90, 200, 240)', sizeW: 36, sizeH: 36, offsetX: 0, offsetY: 2 },
      { color: 'rgb(60, 175, 230)', sizeW: 30, sizeH: 32, offsetX: 39, offsetY: 0 },
      { color: 'rgb(130, 220, 250)', sizeW: 33, sizeH: 28, offsetX: -36, offsetY: 2 },
      { color: 'rgb(70, 190, 215)', sizeW: 29, sizeH: 34, offsetX: -54, offsetY: 0 },
      { color: 'rgb(110, 210, 255)', sizeW: 27, sizeH: 30, offsetX: 51, offsetY: -1 },
      { color: 'rgb(50, 165, 220)', sizeW: 36, sizeH: 24, offsetX: 21, offsetY: 1 },
      { color: 'rgb(150, 230, 250)', sizeW: 30, sizeH: 22, offsetX: -21, offsetY: 0 },
      { color: 'rgb(85, 195, 235)', sizeW: 25, sizeH: 28, offsetX: 66, offsetY: 1 },
      { color: 'rgb(65, 180, 245)', sizeW: 23, sizeH: 30, offsetX: -66, offsetY: -1 },
    ],
    light: [
      { color: 'rgb(65, 144, 173)', sizeW: 45, sizeH: 36, offsetX: 0, offsetY: 2 },
      { color: 'rgb(43, 126, 166)', sizeW: 35, sizeH: 32, offsetX: 65, offsetY: 0 },
      { color: 'rgb(94, 158, 180)', sizeW: 40, sizeH: 28, offsetX: -60, offsetY: 2 },
      { color: 'rgb(50, 137, 155)', sizeW: 35, sizeH: 34, offsetX: -90, offsetY: 0 },
      { color: 'rgb(79, 151, 184)', sizeW: 38, sizeH: 30, offsetX: 85, offsetY: -1 },
      { color: 'rgb(36, 119, 158)', sizeW: 50, sizeH: 24, offsetX: 35, offsetY: 1 },
      { color: 'rgb(108, 166, 180)', sizeW: 40, sizeH: 22, offsetX: -35, offsetY: 0 },
      { color: 'rgb(61, 140, 169)', sizeW: 35, sizeH: 28, offsetX: 110, offsetY: 1 },
      { color: 'rgb(47, 130, 176)', sizeW: 30, sizeH: 30, offsetX: -110, offsetY: -1 },
    ],
  },
  gold: {
    dark: [
      { color: 'rgb(240, 190, 60)', sizeW: 36, sizeH: 36, offsetX: 0, offsetY: 2 },
      { color: 'rgb(255, 210, 90)', sizeW: 30, sizeH: 32, offsetX: 39, offsetY: 0 },
      { color: 'rgb(225, 165, 40)', sizeW: 33, sizeH: 28, offsetX: -36, offsetY: 2 },
      { color: 'rgb(250, 200, 70)', sizeW: 29, sizeH: 34, offsetX: -54, offsetY: 0 },
      { color: 'rgb(255, 225, 120)', sizeW: 27, sizeH: 30, offsetX: 51, offsetY: -1 },
      { color: 'rgb(230, 175, 50)', sizeW: 36, sizeH: 24, offsetX: 21, offsetY: 1 },
      { color: 'rgb(245, 205, 85)', sizeW: 30, sizeH: 22, offsetX: -21, offsetY: 0 },
      { color: 'rgb(215, 155, 35)', sizeW: 25, sizeH: 28, offsetX: 66, offsetY: 1 },
      { color: 'rgb(255, 215, 100)', sizeW: 23, sizeH: 30, offsetX: -66, offsetY: -1 },
    ],
    light: [
      { color: 'rgb(173, 137, 43)', sizeW: 45, sizeH: 36, offsetX: 0, offsetY: 2 },
      { color: 'rgb(184, 151, 65)', sizeW: 35, sizeH: 32, offsetX: 65, offsetY: 0 },
      { color: 'rgb(162, 119, 29)', sizeW: 40, sizeH: 28, offsetX: -60, offsetY: 2 },
      { color: 'rgb(180, 144, 50)', sizeW: 35, sizeH: 34, offsetX: -90, offsetY: 0 },
      { color: 'rgb(184, 162, 86)', sizeW: 38, sizeH: 30, offsetX: 85, offsetY: -1 },
      { color: 'rgb(166, 126, 36)', sizeW: 50, sizeH: 24, offsetX: 35, offsetY: 1 },
      { color: 'rgb(176, 148, 61)', sizeW: 40, sizeH: 22, offsetX: -35, offsetY: 0 },
      { color: 'rgb(155, 112, 25)', sizeW: 35, sizeH: 28, offsetX: 110, offsetY: 1 },
      { color: 'rgb(184, 155, 72)', sizeW: 30, sizeH: 30, offsetX: -110, offsetY: -1 },
    ],
  },
};

export function getLineColorGradients(colorVariant: BorderBeamColorVariant, isDark: boolean, id: string): string {
  const palette = lineColorPalettes[colorVariant][isDark ? 'dark' : 'light'];
  return palette
    .map(c => {
      const offsetXStr = c.offsetX === 0 ? '' : (c.offsetX > 0 ? ` + ${c.offsetX}px` : ` - ${Math.abs(c.offsetX)}px`);
      const offsetYStr = c.offsetY === 0 ? '' : (c.offsetY > 0 ? ` + ${c.offsetY}px` : ` - ${Math.abs(c.offsetY)}px`);
      return `radial-gradient(ellipse calc(${c.sizeW}px * var(--beam-w-${id})) calc(${c.sizeH}px * var(--beam-h-${id})) at calc(var(--beam-x-${id}) * 100%${offsetXStr}) calc(100%${offsetYStr}), ${c.color}, transparent)`;
    })
    .join(',\n       ');
}

// Inner gradient data matching v5.css exactly
export const lineInnerGradientData = {
  colorful: [
    { color: 'rgba(255, 50, 100, 0.48)', sizeW: 33, sizeH: 30, offsetX: 0, offsetY: 0 },
    { color: 'rgba(40, 180, 220, 0.42)', sizeW: 24, sizeH: 26, offsetX: 39, offsetY: -3 },
    { color: 'rgba(50, 200, 80, 0.48)', sizeW: 27, sizeH: 24, offsetX: -36, offsetY: 0 },
    { color: 'rgba(180, 40, 240, 0.42)', sizeW: 23, sizeH: 28, offsetX: -54, offsetY: -2 },
    { color: 'rgba(255, 160, 30, 0.50)', sizeW: 24, sizeH: 24, offsetX: 51, offsetY: -1 },
    { color: 'rgba(100, 70, 255, 0.45)', sizeW: 30, sizeH: 20, offsetX: 21, offsetY: 0 },
    { color: 'rgba(40, 140, 255, 0.40)', sizeW: 25, sizeH: 18, offsetX: -21, offsetY: -2 },
    { color: 'rgba(240, 50, 180, 0.45)', sizeW: 21, sizeH: 24, offsetX: 66, offsetY: 0 },
    { color: 'rgba(30, 185, 170, 0.52)', sizeW: 18, sizeH: 26, offsetX: -66, offsetY: -1 },
  ],
  mono: [
    { color: 'rgba(200, 200, 200, 0.48)', sizeW: 33, sizeH: 30, offsetX: 0, offsetY: 0 },
    { color: 'rgba(170, 170, 170, 0.42)', sizeW: 24, sizeH: 26, offsetX: 39, offsetY: -3 },
    { color: 'rgba(155, 155, 155, 0.48)', sizeW: 27, sizeH: 24, offsetX: -36, offsetY: 0 },
    { color: 'rgba(185, 185, 185, 0.42)', sizeW: 23, sizeH: 28, offsetX: -54, offsetY: -2 },
    { color: 'rgba(165, 165, 165, 0.50)', sizeW: 24, sizeH: 24, offsetX: 51, offsetY: -1 },
    { color: 'rgba(180, 180, 180, 0.45)', sizeW: 30, sizeH: 20, offsetX: 21, offsetY: 0 },
    { color: 'rgba(160, 160, 160, 0.40)', sizeW: 25, sizeH: 18, offsetX: -21, offsetY: -2 },
    { color: 'rgba(175, 175, 175, 0.45)', sizeW: 21, sizeH: 24, offsetX: 66, offsetY: 0 },
    { color: 'rgba(190, 190, 190, 0.52)', sizeW: 18, sizeH: 26, offsetX: -66, offsetY: -1 },
  ],
  ocean: [
    { color: 'rgba(100, 80, 220, 0.48)', sizeW: 33, sizeH: 30, offsetX: 0, offsetY: 0 },
    { color: 'rgba(60, 120, 255, 0.42)', sizeW: 24, sizeH: 26, offsetX: 39, offsetY: -3 },
    { color: 'rgba(80, 100, 200, 0.48)', sizeW: 27, sizeH: 24, offsetX: -36, offsetY: 0 },
    { color: 'rgba(130, 70, 255, 0.42)', sizeW: 23, sizeH: 28, offsetX: -54, offsetY: -2 },
    { color: 'rgba(70, 130, 255, 0.50)', sizeW: 24, sizeH: 24, offsetX: 51, offsetY: -1 },
    { color: 'rgba(120, 80, 255, 0.45)', sizeW: 30, sizeH: 20, offsetX: 21, offsetY: 0 },
    { color: 'rgba(90, 110, 230, 0.40)', sizeW: 25, sizeH: 18, offsetX: -21, offsetY: -2 },
    { color: 'rgba(110, 90, 240, 0.45)', sizeW: 21, sizeH: 24, offsetX: 66, offsetY: 0 },
    { color: 'rgba(140, 100, 255, 0.52)', sizeW: 18, sizeH: 26, offsetX: -66, offsetY: -1 },
  ],
  sunset: [
    { color: 'rgba(255, 100, 60, 0.48)', sizeW: 33, sizeH: 30, offsetX: 0, offsetY: 0 },
    { color: 'rgba(255, 180, 50, 0.42)', sizeW: 24, sizeH: 26, offsetX: 39, offsetY: -3 },
    { color: 'rgba(255, 140, 70, 0.48)', sizeW: 27, sizeH: 24, offsetX: -36, offsetY: 0 },
    { color: 'rgba(255, 80, 80, 0.42)', sizeW: 23, sizeH: 28, offsetX: -54, offsetY: -2 },
    { color: 'rgba(255, 200, 60, 0.50)', sizeW: 24, sizeH: 24, offsetX: 51, offsetY: -1 },
    { color: 'rgba(255, 120, 50, 0.45)', sizeW: 30, sizeH: 20, offsetX: 21, offsetY: 0 },
    { color: 'rgba(255, 160, 80, 0.40)', sizeW: 25, sizeH: 18, offsetX: -21, offsetY: -2 },
    { color: 'rgba(255, 90, 60, 0.45)', sizeW: 21, sizeH: 24, offsetX: 66, offsetY: 0 },
    { color: 'rgba(255, 70, 70, 0.52)', sizeW: 18, sizeH: 26, offsetX: -66, offsetY: -1 },
  ],
  forest: [
    { color: 'rgba(46, 160, 90,, 0.48)', sizeW: 33, sizeH: 30, offsetX: 0, offsetY: 0 },
    { color: 'rgba(30, 190, 120,, 0.42)', sizeW: 24, sizeH: 26, offsetX: 39, offsetY: -3 },
    { color: 'rgba(70, 180, 70,, 0.48)', sizeW: 27, sizeH: 24, offsetX: -36, offsetY: 0 },
    { color: 'rgba(20, 150, 130,, 0.42)', sizeW: 23, sizeH: 28, offsetX: -54, offsetY: -2 },
    { color: 'rgba(90, 200, 80,, 0.50)', sizeW: 24, sizeH: 24, offsetX: 51, offsetY: -1 },
    { color: 'rgba(40, 170, 110,, 0.45)', sizeW: 30, sizeH: 20, offsetX: 21, offsetY: 0 },
    { color: 'rgba(120, 210, 70,, 0.40)', sizeW: 25, sizeH: 18, offsetX: -21, offsetY: -2 },
    { color: 'rgba(35, 145, 100,, 0.45)', sizeW: 21, sizeH: 24, offsetX: 66, offsetY: 0 },
    { color: 'rgba(60, 195, 140,, 0.52)', sizeW: 18, sizeH: 26, offsetX: -66, offsetY: -1 },
  ],
  candy: [
    { color: 'rgba(240, 70, 170,, 0.48)', sizeW: 33, sizeH: 30, offsetX: 0, offsetY: 0 },
    { color: 'rgba(255, 90, 140,, 0.42)', sizeW: 24, sizeH: 26, offsetX: 39, offsetY: -3 },
    { color: 'rgba(215, 60, 200,, 0.48)', sizeW: 27, sizeH: 24, offsetX: -36, offsetY: 0 },
    { color: 'rgba(255, 110, 180,, 0.42)', sizeW: 23, sizeH: 28, offsetX: -54, offsetY: -2 },
    { color: 'rgba(200, 80, 240,, 0.50)', sizeW: 24, sizeH: 24, offsetX: 51, offsetY: -1 },
    { color: 'rgba(250, 60, 150,, 0.45)', sizeW: 30, sizeH: 20, offsetX: 21, offsetY: 0 },
    { color: 'rgba(230, 120, 220,, 0.40)', sizeW: 25, sizeH: 18, offsetX: -21, offsetY: -2 },
    { color: 'rgba(245, 85, 165,, 0.45)', sizeW: 21, sizeH: 24, offsetX: 66, offsetY: 0 },
    { color: 'rgba(210, 70, 230,, 0.52)', sizeW: 18, sizeH: 26, offsetX: -66, offsetY: -1 },
  ],
  ice: [
    { color: 'rgba(90, 200, 240,, 0.48)', sizeW: 33, sizeH: 30, offsetX: 0, offsetY: 0 },
    { color: 'rgba(60, 175, 230,, 0.42)', sizeW: 24, sizeH: 26, offsetX: 39, offsetY: -3 },
    { color: 'rgba(130, 220, 250,, 0.48)', sizeW: 27, sizeH: 24, offsetX: -36, offsetY: 0 },
    { color: 'rgba(70, 190, 215,, 0.42)', sizeW: 23, sizeH: 28, offsetX: -54, offsetY: -2 },
    { color: 'rgba(110, 210, 255,, 0.50)', sizeW: 24, sizeH: 24, offsetX: 51, offsetY: -1 },
    { color: 'rgba(50, 165, 220,, 0.45)', sizeW: 30, sizeH: 20, offsetX: 21, offsetY: 0 },
    { color: 'rgba(150, 230, 250,, 0.40)', sizeW: 25, sizeH: 18, offsetX: -21, offsetY: -2 },
    { color: 'rgba(85, 195, 235,, 0.45)', sizeW: 21, sizeH: 24, offsetX: 66, offsetY: 0 },
    { color: 'rgba(65, 180, 245,, 0.52)', sizeW: 18, sizeH: 26, offsetX: -66, offsetY: -1 },
  ],
  gold: [
    { color: 'rgba(240, 190, 60,, 0.48)', sizeW: 33, sizeH: 30, offsetX: 0, offsetY: 0 },
    { color: 'rgba(255, 210, 90,, 0.42)', sizeW: 24, sizeH: 26, offsetX: 39, offsetY: -3 },
    { color: 'rgba(225, 165, 40,, 0.48)', sizeW: 27, sizeH: 24, offsetX: -36, offsetY: 0 },
    { color: 'rgba(250, 200, 70,, 0.42)', sizeW: 23, sizeH: 28, offsetX: -54, offsetY: -2 },
    { color: 'rgba(255, 225, 120,, 0.50)', sizeW: 24, sizeH: 24, offsetX: 51, offsetY: -1 },
    { color: 'rgba(230, 175, 50,, 0.45)', sizeW: 30, sizeH: 20, offsetX: 21, offsetY: 0 },
    { color: 'rgba(245, 205, 85,, 0.40)', sizeW: 25, sizeH: 18, offsetX: -21, offsetY: -2 },
    { color: 'rgba(215, 155, 35,, 0.45)', sizeW: 21, sizeH: 24, offsetX: 66, offsetY: 0 },
    { color: 'rgba(255, 215, 100,, 0.52)', sizeW: 18, sizeH: 26, offsetX: -66, offsetY: -1 },
  ],
};

export function getLineInnerGradients(colorVariant: BorderBeamColorVariant, id: string): string {
  const data = lineInnerGradientData[colorVariant];
  return data
    .map(c => {
      const offsetXStr = c.offsetX === 0 ? '' : (c.offsetX > 0 ? ` + ${c.offsetX}px` : ` - ${Math.abs(c.offsetX)}px`);
      const offsetYStr = c.offsetY === 0 ? '' : ` - ${Math.abs(c.offsetY)}px`;
      return `radial-gradient(ellipse calc(${c.sizeW}px * var(--beam-w-${id})) calc(${c.sizeH}px * var(--beam-h-${id})) at calc(var(--beam-x-${id}) * 100%${offsetXStr}) calc(100%${offsetYStr}), ${c.color}, transparent)`;
    })
    .join(',\n    ');
}

export const lineBloomColors = {
  colorful: {
    dark: {
      spikes: [
        { color1: 'rgb(100, 70, 255)', color2: 'rgba(100, 70, 255, 1)' },              // 36%
        { color1: 'rgba(255, 170, 40, 0.59)', color2: 'rgba(255, 170, 40, 0.29)' },    // 50%
        { color1: 'rgb(50, 200, 100)', color2: 'rgba(50, 200, 100, 1)' },              // 64%
        { color1: 'rgba(200, 50, 240, 0.91)', color2: 'rgba(200, 50, 240, 0.45)' },    // 78%
        { color1: 'rgb(40, 140, 255)', color2: 'rgba(40, 140, 255, 1)' },              // 92%
      ],
    },
    light: {
      spikes: [
        { color1: 'rgb(80, 50, 200)', color2: 'rgba(80, 50, 200, 0.8)' },      // 36%
        { color1: 'rgba(210, 130, 0, 0.7)', color2: 'rgba(210, 130, 0, 0.46)' }, // 50%
        { color1: 'rgb(30, 160, 70)', color2: 'rgba(30, 160, 70, 0.82)' },     // 64%
        { color1: 'rgb(160, 30, 190)', color2: 'rgba(160, 30, 190, 0.7)' },    // 78%
        { color1: 'rgb(30, 100, 200)', color2: 'rgba(30, 100, 200, 0.78)' },   // 92%
      ],
    },
  },
  mono: {
    dark: {
      spikes: [
        { color1: 'rgb(200, 200, 200)', color2: 'rgba(200, 200, 200, 1)' },
        { color1: 'rgba(180, 180, 180, 0.59)', color2: 'rgba(180, 180, 180, 0.29)' },
        { color1: 'rgb(190, 190, 190)', color2: 'rgba(190, 190, 190, 1)' },
        { color1: 'rgba(170, 170, 170, 0.91)', color2: 'rgba(170, 170, 170, 0.45)' },
        { color1: 'rgb(185, 185, 185)', color2: 'rgba(185, 185, 185, 1)' },
      ],
    },
    light: {
      spikes: [
        { color1: 'rgb(80, 80, 80)', color2: 'rgba(80, 80, 80, 0.8)' },
        { color1: 'rgba(100, 100, 100, 0.7)', color2: 'rgba(100, 100, 100, 0.46)' },
        { color1: 'rgb(70, 70, 70)', color2: 'rgba(70, 70, 70, 0.82)' },
        { color1: 'rgb(90, 90, 90)', color2: 'rgba(90, 90, 90, 0.7)' },
        { color1: 'rgb(85, 85, 85)', color2: 'rgba(85, 85, 85, 0.78)' },
      ],
    },
  },
  ocean: {
    dark: {
      spikes: [
        { color1: 'rgb(100, 80, 255)', color2: 'rgb(100, 80, 255)' },
        { color1: 'rgba(80, 130, 220, 0.59)', color2: 'rgba(80, 130, 220, 0.29)' },
        { color1: 'rgb(60, 100, 255)', color2: 'rgb(60, 100, 255)' },
        { color1: 'rgba(90, 120, 200, 0.91)', color2: 'rgba(90, 120, 200, 0.45)' },
        { color1: 'rgb(120, 90, 255)', color2: 'rgb(120, 90, 255)' },
      ],
    },
    light: {
      spikes: [
        { color1: 'rgb(50, 40, 180)', color2: 'rgba(50, 40, 180, 0.8)' },
        { color1: 'rgba(40, 80, 200, 0.7)', color2: 'rgba(40, 80, 200, 0.46)' },
        { color1: 'rgb(30, 50, 190)', color2: 'rgba(30, 50, 190, 0.82)' },
        { color1: 'rgb(60, 90, 180)', color2: 'rgba(60, 90, 180, 0.7)' },
        { color1: 'rgb(70, 60, 200)', color2: 'rgba(70, 60, 200, 0.78)' },
      ],
    },
  },
  sunset: {
    dark: {
      spikes: [
        { color1: 'rgb(255, 100, 80)', color2: 'rgb(255, 100, 80)' },
        { color1: 'rgba(255, 150, 80, 0.59)', color2: 'rgba(255, 150, 80, 0.29)' },
        { color1: 'rgb(255, 80, 60)', color2: 'rgb(255, 80, 60)' },
        { color1: 'rgba(255, 120, 50, 0.91)', color2: 'rgba(255, 120, 50, 0.45)' },
        { color1: 'rgb(255, 140, 70)', color2: 'rgb(255, 140, 70)' },
      ],
    },
    light: {
      spikes: [
        { color1: 'rgb(200, 60, 30)', color2: 'rgba(200, 60, 30, 0.8)' },
        { color1: 'rgba(220, 100, 20, 0.7)', color2: 'rgba(220, 100, 20, 0.46)' },
        { color1: 'rgb(180, 40, 20)', color2: 'rgba(180, 40, 20, 0.82)' },
        { color1: 'rgb(210, 80, 10)', color2: 'rgba(210, 80, 10, 0.7)' },
        { color1: 'rgb(190, 70, 30)', color2: 'rgba(190, 70, 30, 0.78)' },
      ],
    },
  },
  forest: {
    dark: {
      spikes: [
        { color1: 'rgb(46, 160, 90)', color2: 'rgb(30, 190, 120)' },
        { color1: 'rgba(70, 180, 70,, 0.59)', color2: 'rgba(20, 150, 130,, 0.29)' },
        { color1: 'rgb(90, 200, 80)', color2: 'rgb(40, 170, 110)' },
        { color1: 'rgba(120, 210, 70,, 0.91)', color2: 'rgba(35, 145, 100,, 0.45)' },
        { color1: 'rgb(60, 195, 140)', color2: 'rgb(46, 160, 90)' },
      ],
    },
    light: {
      spikes: [
        { color1: 'rgb(33, 115, 65)', color2: 'rgba(22, 137, 86,, 0.8)' },
        { color1: 'rgba(50, 130, 50,, 0.7)', color2: 'rgba(14, 108, 94,, 0.46)' },
        { color1: 'rgb(65, 144, 58)', color2: 'rgba(29, 122, 79,, 0.82)' },
        { color1: 'rgb(86, 151, 50)', color2: 'rgba(25, 104, 72,, 0.7)' },
        { color1: 'rgb(43, 140, 101)', color2: 'rgba(33, 115, 65,, 0.78)' },
      ],
    },
  },
  candy: {
    dark: {
      spikes: [
        { color1: 'rgb(240, 70, 170)', color2: 'rgb(255, 90, 140)' },
        { color1: 'rgba(215, 60, 200,, 0.59)', color2: 'rgba(255, 110, 180,, 0.29)' },
        { color1: 'rgb(200, 80, 240)', color2: 'rgb(250, 60, 150)' },
        { color1: 'rgba(230, 120, 220,, 0.91)', color2: 'rgba(245, 85, 165,, 0.45)' },
        { color1: 'rgb(210, 70, 230)', color2: 'rgb(240, 70, 170)' },
      ],
    },
    light: {
      spikes: [
        { color1: 'rgb(173, 50, 122)', color2: 'rgba(184, 65, 101,, 0.8)' },
        { color1: 'rgba(155, 43, 144,, 0.7)', color2: 'rgba(184, 79, 130,, 0.46)' },
        { color1: 'rgb(144, 58, 173)', color2: 'rgba(180, 43, 108,, 0.82)' },
        { color1: 'rgb(166, 86, 158)', color2: 'rgba(176, 61, 119,, 0.7)' },
        { color1: 'rgb(151, 50, 166)', color2: 'rgba(173, 50, 122,, 0.78)' },
      ],
    },
  },
  ice: {
    dark: {
      spikes: [
        { color1: 'rgb(90, 200, 240)', color2: 'rgb(60, 175, 230)' },
        { color1: 'rgba(130, 220, 250,, 0.59)', color2: 'rgba(70, 190, 215,, 0.29)' },
        { color1: 'rgb(110, 210, 255)', color2: 'rgb(50, 165, 220)' },
        { color1: 'rgba(150, 230, 250,, 0.91)', color2: 'rgba(85, 195, 235,, 0.45)' },
        { color1: 'rgb(65, 180, 245)', color2: 'rgb(90, 200, 240)' },
      ],
    },
    light: {
      spikes: [
        { color1: 'rgb(65, 144, 173)', color2: 'rgba(43, 126, 166,, 0.8)' },
        { color1: 'rgba(94, 158, 180,, 0.7)', color2: 'rgba(50, 137, 155,, 0.46)' },
        { color1: 'rgb(79, 151, 184)', color2: 'rgba(36, 119, 158,, 0.82)' },
        { color1: 'rgb(108, 166, 180)', color2: 'rgba(61, 140, 169,, 0.7)' },
        { color1: 'rgb(47, 130, 176)', color2: 'rgba(65, 144, 173,, 0.78)' },
      ],
    },
  },
  gold: {
    dark: {
      spikes: [
        { color1: 'rgb(240, 190, 60)', color2: 'rgb(255, 210, 90)' },
        { color1: 'rgba(225, 165, 40,, 0.59)', color2: 'rgba(250, 200, 70,, 0.29)' },
        { color1: 'rgb(255, 225, 120)', color2: 'rgb(230, 175, 50)' },
        { color1: 'rgba(245, 205, 85,, 0.91)', color2: 'rgba(215, 155, 35,, 0.45)' },
        { color1: 'rgb(255, 215, 100)', color2: 'rgb(240, 190, 60)' },
      ],
    },
    light: {
      spikes: [
        { color1: 'rgb(173, 137, 43)', color2: 'rgba(184, 151, 65,, 0.8)' },
        { color1: 'rgba(162, 119, 29,, 0.7)', color2: 'rgba(180, 144, 50,, 0.46)' },
        { color1: 'rgb(184, 162, 86)', color2: 'rgba(166, 126, 36,, 0.82)' },
        { color1: 'rgb(176, 148, 61)', color2: 'rgba(155, 112, 25,, 0.7)' },
        { color1: 'rgb(184, 155, 72)', color2: 'rgba(173, 137, 43,, 0.78)' },
      ],
    },
  },
};

export function withAlpha(color: string, alpha: number): string {
  const rgbaMatch = color.match(/^rgba\(\s*([\d.]+)\s*,\s*([\d.]+)\s*,\s*([\d.]+)\s*,\s*[\d.]+\s*\)$/);
  if (rgbaMatch) return `rgba(${rgbaMatch[1]}, ${rgbaMatch[2]}, ${rgbaMatch[3]}, ${alpha})`;
  const rgbMatch = color.match(/^rgb\(\s*([\d.]+)\s*,\s*([\d.]+)\s*,\s*([\d.]+)\s*\)$/);
  if (rgbMatch) return `rgba(${rgbMatch[1]}, ${rgbMatch[2]}, ${rgbMatch[3]}, ${alpha})`;
  return color;
}

export function attenuateSpike(color: string, factor: number): string {
  const rgbaMatch = color.match(/^rgba\(\s*([\d.]+)\s*,\s*([\d.]+)\s*,\s*([\d.]+)\s*,\s*([\d.]+)\s*\)$/);
  if (rgbaMatch) return `rgba(${rgbaMatch[1]}, ${rgbaMatch[2]}, ${rgbaMatch[3]}, ${(parseFloat(rgbaMatch[4]) * factor).toFixed(2)})`;
  const rgbMatch = color.match(/^rgb\(\s*([\d.]+)\s*,\s*([\d.]+)\s*,\s*([\d.]+)\s*\)$/);
  if (rgbMatch) return `rgba(${rgbMatch[1]}, ${rgbMatch[2]}, ${rgbMatch[3]}, ${factor.toFixed(2)})`;
  return color;
}

export function getLineBloomGradients(colorVariant: BorderBeamColorVariant, isDark: boolean, id: string): string {
  const spikeColors = getSpikeColors(colorVariant, isDark);
  const bloomData = lineBloomColors[colorVariant][isDark ? 'dark' : 'light'];
  const isMono = colorVariant === 'mono';

  // Mono uses uniform gray so thin spikes at full opacity look like harsh bars.
  // Attenuate opacity and widen the thin gradients so they appear as soft glows.
  const att = isMono ? 0.14 : 1;
  const sc1     = isMono ? attenuateSpike(spikeColors.primary, 0.14) : spikeColors.primary;
  const sc1_mid = isMono ? attenuateSpike(spikeColors.primary, 0.09) : spikeColors.primary;
  const sc2     = isMono ? attenuateSpike(spikeColors.secondary, 0.12) : spikeColors.secondary;
  const sc2_mid = isMono ? withAlpha(spikeColors.secondary, 0.06) : withAlpha(spikeColors.secondary, 0.49);

  const spikes = bloomData.spikes.map(s => isMono
    ? { color1: attenuateSpike(s.color1, att), color2: attenuateSpike(s.color2, att * 0.7) }
    : s
  );

  // Mono: wide, blurred soft spikes; shortened heights
  const thinW1 = isMono ? '12px'  : '0.8px';
  const thinW2 = isMono ? '14px'  : '2px';
  const thinW3 = isMono ? '12px'  : '1.2px';
  const thinW4 = isMono ? '10px'  : '0.6px';
  const thinH1 = isMono ? '42px'  : '92px';
  const thinH2 = isMono ? '38px'  : '72px';
  const thinH3 = isMono ? '40px'  : '85px';
  const thinH4 = isMono ? '32px'  : '60px';
  const thinLW = isMono ? '12px'  : '1px';

  // Main glow: center dot + ambient — mono gets 50% lower opacity
  const glowDotC   = isMono ? 'rgba(255, 255, 255, 0.5)'  : 'rgba(255, 255, 255, 1)';
  const glowDot20  = isMono ? 'rgba(255, 255, 255, 0.45)' : 'rgba(255, 255, 255, 0.9)';
  const glowDot50  = isMono ? 'rgba(255, 255, 255, 0.25)' : 'rgba(255, 255, 255, 0.5)';
  const glowAmbC   = isMono ? 'rgba(255, 255, 255, 0.15)' : 'rgba(255, 255, 255, 0.3)';
  const glowAmb25  = isMono ? 'rgba(255, 255, 255, 0.06)' : 'rgba(255, 255, 255, 0.12)';
  const glowAmb55  = isMono ? 'rgba(255, 255, 255, 0.015)': 'rgba(255, 255, 255, 0.03)';

  if (isDark) {
    return `radial-gradient(ellipse calc(${thinW1} * var(--beam-spike-${id}) * var(--beam-spike-mul, 1)) calc(${thinH1} * var(--beam-h-${id}) * var(--beam-spike-mul, 1)) at 8% calc(100% - 2px), ${sc1}, ${sc1_mid} 30%, transparent 88%),
       radial-gradient(ellipse calc(10px * var(--beam-spike2-${id}) * var(--beam-spike-mul, 1)) calc(35px * var(--beam-h-${id}) * var(--beam-spike-mul, 1)) at 22% calc(100% - 4px), ${sc2}, ${sc2_mid} 50%, transparent 95%),
       radial-gradient(ellipse calc(${thinW2} * (2 - var(--beam-spike-${id})) * var(--beam-spike-mul, 1)) calc(${thinH2} * var(--beam-h-${id}) * var(--beam-spike-mul, 1)) at 36% calc(100% - 3px), ${spikes[0].color1}, ${spikes[0].color2} 40%, transparent 90%),
       radial-gradient(ellipse calc(14px * var(--beam-spike2-${id}) * var(--beam-spike-mul, 1)) calc(28px * var(--beam-h-${id}) * var(--beam-spike-mul, 1)) at 50% calc(100% - 2px), ${spikes[1].color1}, ${spikes[1].color2} 55%, transparent 96%),
       radial-gradient(ellipse calc(${thinW3} * (2 - var(--beam-spike2-${id})) * var(--beam-spike-mul, 1)) calc(${thinH3} * var(--beam-h-${id}) * var(--beam-spike-mul, 1)) at 64% calc(100% - 4px), ${spikes[2].color1}, ${spikes[2].color2} 35%, transparent 89%),
       radial-gradient(ellipse calc(7px * var(--beam-spike-${id}) * var(--beam-spike-mul, 1)) calc(45px * var(--beam-h-${id}) * var(--beam-spike-mul, 1)) at 78% calc(100% - 2px), ${spikes[3].color1}, ${spikes[3].color2} 48%, transparent 94%),
       radial-gradient(ellipse calc(${thinW4} * (2 - var(--beam-spike-${id})) * var(--beam-spike-mul, 1)) calc(${thinH4} * var(--beam-h-${id}) * var(--beam-spike-mul, 1)) at 92% calc(100% - 3px), ${spikes[4].color1}, ${spikes[4].color2} 42%, transparent 91%),
       radial-gradient(ellipse calc(21px * var(--beam-spike-${id})) calc(15px * var(--beam-spike2-${id})) at calc(var(--beam-x-${id}) * 100%) calc(100% + 1px), ${glowDotC} 0%, ${glowDot20} 20%, ${glowDot50} 50%, transparent 100%),
       radial-gradient(ellipse calc(42px * var(--beam-w-${id})) calc(40px * var(--beam-h-${id})) at calc(var(--beam-x-${id}) * 100%) 100%, ${glowAmbC} 0%, ${glowAmb25} 25%, ${glowAmb55} 55%, transparent 80%)`;
  } else {
    const sc1_lt = isMono ? attenuateSpike(spikeColors.primary, 0.11) : withAlpha(spikeColors.primary, 0.85);
    const sc2_lt = isMono ? attenuateSpike(spikeColors.secondary, 0.09) : withAlpha(spikeColors.secondary, 0.7);
    return `radial-gradient(ellipse calc(${thinW1} * var(--beam-spike-${id}) * var(--beam-spike-mul, 1)) calc(${thinH1} * var(--beam-h-${id}) * var(--beam-spike-mul, 1)) at 8% calc(100% - 2px), ${sc1}, ${sc1_lt} 30%, transparent 88%),
       radial-gradient(ellipse calc(10px * var(--beam-spike2-${id}) * var(--beam-spike-mul, 1)) calc(35px * var(--beam-h-${id}) * var(--beam-spike-mul, 1)) at 22% calc(100% - 4px), ${sc2}, ${sc2_lt} 50%, transparent 95%),
       radial-gradient(ellipse calc(${thinW2} * (2 - var(--beam-spike-${id})) * var(--beam-spike-mul, 1)) calc(${thinH2} * var(--beam-h-${id}) * var(--beam-spike-mul, 1)) at 36% calc(100% - 3px), ${spikes[0].color1}, ${spikes[0].color2} 40%, transparent 90%),
       radial-gradient(ellipse calc(14px * var(--beam-spike2-${id}) * var(--beam-spike-mul, 1)) calc(28px * var(--beam-h-${id}) * var(--beam-spike-mul, 1)) at 50% calc(100% - 2px), ${spikes[1].color1}, ${spikes[1].color2} 55%, transparent 96%),
       radial-gradient(ellipse calc(${thinW3} * (2 - var(--beam-spike2-${id})) * var(--beam-spike-mul, 1)) calc(${thinH3} * var(--beam-h-${id}) * var(--beam-spike-mul, 1)) at 64% calc(100% - 4px), ${spikes[2].color1}, ${spikes[2].color2} 35%, transparent 89%),
       radial-gradient(ellipse calc(7px * var(--beam-spike-${id}) * var(--beam-spike-mul, 1)) calc(45px * var(--beam-h-${id}) * var(--beam-spike-mul, 1)) at 78% calc(100% - 2px), ${spikes[3].color1}, ${spikes[3].color2} 48%, transparent 94%),
       radial-gradient(ellipse calc(${thinLW} * (2 - var(--beam-spike-${id})) * var(--beam-spike-mul, 1)) calc(${thinH4} * var(--beam-h-${id}) * var(--beam-spike-mul, 1)) at 92% calc(100% - 3px), ${spikes[4].color1}, ${spikes[4].color2} 42%, transparent 91%),
       radial-gradient(ellipse calc(50px * var(--beam-w-${id})) calc(32px * var(--beam-h-${id})) at calc(var(--beam-x-${id}) * 100%) calc(100%), rgba(0, 0, 0, 0.5) 0%, rgba(0, 0, 0, 0.18) 30%, rgba(0, 0, 0, 0.03) 60%, transparent 85%)`;
  }
}

/* ──────────────────────────────────────────────────────────────────────────
 * Pulse family (breathing glow, no rotation) — ported from the v5 prototype
 * Card 4 ("pulse-inner", contained) and Card 5 ("pulse-outside", outward bloom).
 *
 * Both effects animate three independent size/drift regions (g1/g2/g3) and four
 * per-quadrant opacity oscillators (tl/tr/bl/br) on desynced periods, plus a
 * global height oscillator (gh) and a hue-shift filter. The gradient COLORS come
 * from the shared `colorPalettes` (so every color variant + strength works), while
 * the geometry below (sizes/positions/region/quadrant) is identical across colors.
 * ──────────────────────────────────────────────────────────────────────────*/

