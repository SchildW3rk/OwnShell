import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import { test } from 'node:test';
import {
  BroadcastTimeoutError,
  execBounded,
  TailBuffer,
  type ExecClient,
} from '../electron/ipc/ssh/broadcast';

class FakeChannel extends EventEmitter {
  stderr = new EventEmitter();
  signals: string[] = [];
  closed = false;
  signal(name: string) {
    this.signals.push(name);
  }
  close() {
    this.closed = true;
  }
}

function fakeClient() {
  const channel = new FakeChannel();
  const commands: string[] = [];
  const client: ExecClient = {
    exec(command, callback) {
      commands.push(command);
      callback(undefined, channel as never);
    },
  };
  return { client, channel, commands };
}

test('output keeps its end and memory stays bounded while streaming', () => {
  const buffer = new TailBuffer(4);
  for (const chunk of ['0123', '4567', '89ab', 'c']) buffer.push(chunk);
  assert.equal(buffer.value(), '9abc');
  assert.equal(buffer.truncated, true);
  const small = new TailBuffer(10);
  small.push('short');
  assert.equal(small.value(), 'short');
  assert.equal(small.truncated, false);
});

test('a finished command reports exit code and both streams', async () => {
  const { client, channel } = fakeClient();
  const pending = execBounded(client, 'uptime', new AbortController().signal);
  channel.emit('data', Buffer.from('up 3 days\n'));
  channel.stderr.emit('data', Buffer.from('warn\n'));
  channel.emit('close', 2);
  assert.deepEqual(await pending, {
    stdout: 'up 3 days\n',
    stderr: 'warn\n',
    exitCode: 2,
    truncated: false,
  });
});

test('the time limit kills and closes the channel', async () => {
  const { client, channel } = fakeClient();
  const deadline = new AbortController();
  const pending = execBounded(client, 'sleep 999', deadline.signal);
  deadline.abort();
  await assert.rejects(pending, BroadcastTimeoutError);
  assert.deepEqual(channel.signals, ['KILL']);
  assert.equal(channel.closed, true);
});

test('a command is never started once the deadline has passed', async () => {
  const { client, commands } = fakeClient();
  const deadline = new AbortController();
  deadline.abort();
  await assert.rejects(execBounded(client, 'rm -rf /tmp/x', deadline.signal), /Not started/);
  assert.deepEqual(commands, []);
});
