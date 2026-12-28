// Loaded with --import by release.test.mjs: pipes count as a terminal, for that run and what it starts. The scripts of the site know nothing
// about it, so nothing can switch it on outside the tests. "ignore" (the null device) stays what it is.
import { fstatSync } from 'node:fs';
import tty from 'node:tty';
tty.isatty = (fd) => !fstatSync(fd).isCharacterDevice();
