#!/usr/bin/env node
import { PRODUCT_NAME, PROTOCOL_VERSION } from '@boundary-manager/core';
import { commands } from './commands/index.js';

const command = process.argv[2];

if (command === '--version' || command === '-v') {
  console.log(`bm 0.0.0 (protocol ${PROTOCOL_VERSION})`);
} else if (command === undefined || command === '--help' || command === '-h') {
  console.log(`${PRODUCT_NAME} CLI（M0 骨架）`);
  console.log('用法: bm <command>');
  console.log('当前可用: --version');
  for (const c of commands) console.log(`  ${c.name}  ${c.describe}`);
} else {
  const found = commands.find((c) => c.name === command);
  if (!found) {
    console.log(`bm: 未知命令 "${command}"。可用命令见 bm --help。`);
    process.exitCode = 1;
  } else {
    process.exitCode = await found.run(process.argv.slice(3));
  }
}
