# The Google Script shares the health rules with the tests of the website.
open('script/health.gs', 'w').write('// Generated from app/health.mjs by build.py.\n' + open('app/health.mjs').read().replace('export function', 'function').replace('const DAY', 'var DAY'))
