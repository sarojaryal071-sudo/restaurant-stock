#!/usr/bin/env python3
"""
One-off generator for backend/src/data/countries.json (reviewed and committed; nothing here runs at runtime).
Sources, all offline once installed:
  * ISO 3166 codes and zones   : the system tz database (/usr/share/zoneinfo/iso3166.tab and zone.tab)
  * English country names      : Node's Intl.DisplayNames (CLDR)
  * Default currency (ISO 4217): CLDR territory currencies via Babel (pip install babel, development only)
  * Zones are kept only if this Node's Intl knows them (the test re-checks that).
Run:  python3 backend/scripts/generate-countries.py > backend/src/data/countries.json
"""
import json, subprocess, sys
from babel.core import get_global

DEFAULT_ZONE = {  # the zone most people mean when a country has several (zone.tab lists them in no useful order)
  'AU': 'Australia/Sydney', 'BR': 'America/Sao_Paulo', 'CA': 'America/Toronto', 'RU': 'Europe/Moscow', 'CN': 'Asia/Shanghai',
  'MX': 'America/Mexico_City', 'ID': 'Asia/Jakarta', 'KZ': 'Asia/Almaty', 'CL': 'America/Santiago', 'AR': 'America/Argentina/Buenos_Aires',
  'CD': 'Africa/Kinshasa', 'US': 'America/New_York', 'GL': 'America/Nuuk', 'MN': 'Asia/Ulaanbaatar', 'EC': 'America/Guayaquil',
  'PT': 'Europe/Lisbon', 'ES': 'Europe/Madrid', 'UA': 'Europe/Kyiv', 'UZ': 'Asia/Tashkent', 'PF': 'Pacific/Tahiti', 'FM': 'Pacific/Pohnpei',
  'KI': 'Pacific/Tarawa', 'NZ': 'Pacific/Auckland', 'MY': 'Asia/Kuala_Lumpur', 'PG': 'Pacific/Port_Moresby', 'SJ': 'Arctic/Longyearbyen',
  'TF': 'Indian/Kerguelen', 'UM': 'Pacific/Wake', 'MH': 'Pacific/Majuro',
}
names = json.loads(subprocess.check_output(['node', '-e', '''
  const dn = new Intl.DisplayNames(['en'], { type: 'region' }); const out = {};
  for (const l of require("fs").readFileSync("/usr/share/zoneinfo/iso3166.tab", "utf8").split("\\n")) { if (!l || l[0] === "#") continue; const c = l.split("\\t")[0]; out[c] = dn.of(c); }
  const ok = {}; for (const l of require("fs").readFileSync("/usr/share/zoneinfo/zone.tab", "utf8").split("\\n")) { if (!l || l[0] === "#") continue; const z = l.split("\\t")[2]; try { new Intl.DateTimeFormat("en", { timeZone: z }); ok[z] = 1; } catch (e) {} }
  console.log(JSON.stringify({ names: out, zones: ok }));''']).decode())
valid_zone = names['zones']; names = names['names']
zones = {}
for l in open('/usr/share/zoneinfo/zone.tab'):
    if not l.strip() or l[0] == '#': continue
    p = l.rstrip('\n').split('\t'); zones.setdefault(p[0], []).append(p[2])
cur = get_global('territory_currencies')
def currency(c):
    for code, start, end, tender in cur.get(c, []):
        if end is None and tender: return code
    return None
out = []
for c in sorted(names, key=lambda k: names[k]):
    zs = sorted(z for z in zones.get(c, []) if z in valid_zone)
    if not zs: zs = [DEFAULT_ZONE.get(c, 'UTC')]
    d = DEFAULT_ZONE.get(c, zs[0])
    if d not in zs and d != 'UTC': zs.append(d); zs.sort()
    out.append({'code': c, 'name': names[c], 'currency': currency(c), 'timezone': d, 'zones': zs})
json.dump(out, sys.stdout, ensure_ascii=False, indent=1); print()
