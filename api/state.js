import { readLog, writeLog } from '../lib/log-store.js';

export async function GET(request) {
  return readLog(request);
}

export async function PUT(request) {
  return writeLog(request);
}
