import assert from 'node:assert/strict';
import { test } from 'node:test';
import {
  lowestFreeNumber,
  tmuxAttachLine,
  tmuxNumberFor,
  tmuxRemoteCommand,
} from '../src/components/terminal-view/persistentSession';

test('each terminal tab of a host keeps its own tmux session number', () => {
  assert.equal(lowestFreeNumber([1, 2, 4]), 3);
  const open = new Set(['a', 'b']);
  assert.equal(tmuxNumberFor('a', 'h1', open), 1);
  assert.equal(tmuxNumberFor('b', 'h1', open), 2);
  assert.equal(tmuxNumberFor('a', 'h1', open), 1, 'reconnect keeps the number');
  assert.equal(tmuxNumberFor('c', 'h2', open), 1, 'other hosts count separately');
  // Tab a was closed: its number is free again for a new tab.
  assert.equal(tmuxNumberFor('d', 'h1', new Set(['b', 'd'])), 1);
});

test('the message cannot break out of the remote command', () => {
  const evil = 'tmux fehlt: "$(rm -rf ~)" `x`';
  assert.equal(
    tmuxRemoteCommand(2, evil),
    'command -v tmux >/dev/null 2>&1 && tmux new-session -A -s ownshell-2 && exit; echo "tmux fehlt: rm -rf  x"; exec "$SHELL" -l'
  );
  assert.equal(
    tmuxAttachLine(3, 'Verbindungsabbrüche'),
    ' command -v tmux >/dev/null 2>&1 && exec tmux new-session -A -s ownshell-3 || echo "Verbindungsabbrüche"\r'
  );
});
