import assert from 'node:assert/strict';
import { test } from 'node:test';
import { app, dialog } from 'electron';
import { nativeDialogLanguage } from '../electron/ipc/dialog-language';
import { confirmPrivateDestination } from '../electron/ipc/s3/private-destination';
import { privateDestination as en } from '../src/i18n/locales/en/common.json';
import { privateDestination as de } from '../src/i18n/locales/de/common.json';

test('native S3 and MongoDB dialogs use saved language, then preferred system locales', async (t) => {
  const request = t.mock.method(dialog, 'showMessageBox', async () => ({ response: 1 }));
  const languages = t.mock.method(app, 'getPreferredSystemLanguages', () => ['fr-FR', 'de-AT', 'en-US']);
  const locale = t.mock.method(app, 'getLocale', () => 'en-US');
  await confirmPrivateDestination('s3', 'storage.test');
  await confirmPrivateDestination('mongodb', 'database.test');
  assert.equal(request.mock.calls[0].arguments[0].message, de.s3);
  assert.equal(request.mock.calls[1].arguments[0].message, de.mongodb);
  await confirmPrivateDestination('mongodb', 'database.test', { get: async () => 'en' });
  assert.equal(request.mock.calls[2].arguments[0].message, en.mongodb);
  languages.mock.mockImplementation(() => ['fr-CA']);
  locale.mock.mockImplementation(() => 'de-DE');
  assert.equal(await nativeDialogLanguage(), 'de');
  locale.mock.mockImplementation(() => 'fr-FR');
  assert.equal(await nativeDialogLanguage(), 'en');
});
