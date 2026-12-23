# The Google Script shares the health rules with the tests of the website.
open('script/health.gs', 'w').write('// Generated from app/health.mjs by build.py.\n' + open('app/health.mjs').read().replace('export function', 'function').replace('const DAY', 'var DAY'))
# The setup helper carries its own copy of the lesson and of the script it installs.
open('extension/lesson.js', 'w').write('// Generated from prentice/apps-script.mjs by build.py.\n' + open('prentice/apps-script.mjs').read())
open('extension/script.gs', 'w').write(open('script/Code.gs').read() + '\n' + open('script/health.gs').read())
