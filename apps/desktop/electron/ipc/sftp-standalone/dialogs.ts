import { BrowserWindow, dialog } from 'electron';
import { transfers as de } from '../../../src/i18n/locales/de/common.json';
import { transfers as en } from '../../../src/i18n/locales/en/common.json';
import { nativeDialogLanguage } from '../dialog-language';
import { grantLocalTransferPath } from '../../sftp/bulk-transfer/local-grants';
import { logger } from '../../logger';
import { safeHandle } from '../safe-ipc';
import { errorResponse, getErrorMessage } from './helpers';
import { droppedFilesSchema, localDirectorySchema, openDialogSchema, saveDialogSchema } from './schemas';
import * as os from 'os';
import * as path from 'path';

export function registerSFTPDialogHandlers(): void {
  // Only the isolated preload can submit paths from Electron-backed File objects on this channel.
  safeHandle('sftp:grant-dropped-files', droppedFilesSchema, async (event, paths) => {
    try {
      const files = await Promise.all(paths.map((file) => grantLocalTransferPath(event.sender, file, 'upload')));
      return { success: true, files };
    } catch (error) {
      return errorResponse(error);
    }
  });

  safeHandle('sftp:show-save-dialog', saveDialogSchema, async (event, params) => {
    try {
      const defaultPath = params.defaultPath
        ? path.join(os.homedir(), 'Downloads', path.basename(params.defaultPath))
        : os.homedir();

      const result = await dialog.showSaveDialog({
        title: params.title || 'Save File',
        defaultPath,
      });

      if (!result.canceled && result.filePath) {
        await grantLocalTransferPath(event.sender, result.filePath, 'download', false);
      }
      return {
        success: true,
        canceled: result.canceled,
        filePath: result.filePath,
      };
    } catch (error) {
      return errorResponse(error);
    }
  });

  safeHandle('sftp:show-open-dialog', openDialogSchema, async (event, params) => {
    try {
      const properties: Array<'openFile' | 'openDirectory' | 'multiSelections'> = [];

      const directories = params.directories || params.transferFolder;
      if (directories) {
        properties.push('openDirectory');
      } else {
        properties.push('openFile');
      }

      if (params.multiple) {
        properties.push('multiSelections');
      }

      const title = params.transferFolder
        ? ((await nativeDialogLanguage()) === 'de' ? de : en).chooseLocalFolder
        : params.title || 'Select Files';
      const options = { title, properties };
      const window = BrowserWindow.fromWebContents?.(event.sender);
      const result = window ? await dialog.showOpenDialog(window, options) : await dialog.showOpenDialog(options);
      if (!result.canceled) {
        await Promise.all(result.filePaths.map(async (file) => {
          await grantLocalTransferPath(event.sender, file, 'upload', !!directories);
          if (params.transferFolder) await grantLocalTransferPath(event.sender, file, 'download', true);
        }));
      }

      return {
        success: true,
        canceled: result.canceled,
        filePaths: result.filePaths,
      };
    } catch (error) {
      return errorResponse(error);
    }
  });

  safeHandle('sftp:list-local-directory', localDirectorySchema, async (_event, params) => {
    try {
      const fs = await import('fs/promises');
      const pathModule = await import('path');

      const dirPath = params.path || os.homedir();
      const entries = await fs.readdir(dirPath, { withFileTypes: true });

      const files = await Promise.all(
        entries
          .filter((entry) => !entry.name.startsWith('.'))
          .map(async (entry) => {
            const fullPath = pathModule.join(dirPath, entry.name);
            try {
              const stats = await fs.stat(fullPath);
              return {
                name: entry.name,
                path: fullPath,
                isDirectory: entry.isDirectory(),
                size: stats.size,
                modifiedAt: stats.mtimeMs,
              };
            } catch {
              return null;
            }
          })
      );

      const validFiles = files.filter((file): file is NonNullable<typeof file> => file !== null);
      validFiles.sort((a, b) => {
        if (a.isDirectory && !b.isDirectory) return -1;
        if (!a.isDirectory && b.isDirectory) return 1;
        return a.name.localeCompare(b.name);
      });

      return { success: true, files: validFiles };
    } catch (error) {
      const errorMessage = getErrorMessage(error);
      logger.error('Failed to list local directory', { path: params.path, error: errorMessage });
      return { success: false, error: { message: errorMessage } };
    }
  });
}
