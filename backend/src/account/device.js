'use strict';
// Turns a raw user-agent string into a short, harmless label such as "iPhone - Safari". Only the label is ever stored or shown.
function label(ua) {
  const s = String(ua || '').slice(0, 400);
  if (!s) return 'Unknown device';
  let device = 'Computer';
  if (/iPhone/i.test(s)) device = 'iPhone';
  else if (/iPad/i.test(s)) device = 'iPad';
  else if (/Android/i.test(s)) device = /Mobile/i.test(s) ? 'Android phone' : 'Android tablet';
  else if (/Windows/i.test(s)) device = 'Windows';
  else if (/Macintosh|Mac OS X/i.test(s)) device = 'Mac';
  else if (/CrOS/i.test(s)) device = 'Chromebook';
  else if (/Linux/i.test(s)) device = 'Linux';
  let browser = 'Browser';
  if (/EdgA?\/|Edg\//i.test(s)) browser = 'Edge';
  else if (/OPR\/|Opera/i.test(s)) browser = 'Opera';
  else if (/FxiOS|Firefox/i.test(s)) browser = 'Firefox';
  else if (/CriOS|Chrome\//i.test(s)) browser = 'Chrome';
  else if (/Safari\//i.test(s)) browser = 'Safari';
  return device + ' - ' + browser;
}
module.exports = { label };
