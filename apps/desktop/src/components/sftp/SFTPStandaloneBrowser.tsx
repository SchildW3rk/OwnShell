/**
 * SFTP Standalone Browser (v1.16.0)
 *
 * Dual-pane file browser for SFTP-only connections.
 * Left pane: Local filesystem
 * Right pane: Remote SFTP server
 *
 * Integrates with BulkTransferEngine for queue-based transfers.
 */

import React, { useState, useCallback, useEffect, useRef } from 'react';
import { useTranslation } from 'react-i18next';
import { HostsTable } from '@ownshell/core';
import { useQueryClient } from '@tanstack/react-query';
import {
  useSFTPConnect,
  useSFTPDisconnect,
  useAddTransfer,
  useTransferEvents,
  type TransferProgressEvent,
} from '../../hooks/sftp';
import { TransferSelectionBar } from './pane/TransferSelectionBar';
import type { FileSelection } from './pane/types';
import { queryKeys } from '../../lib/queryClient';
import { LocalPane } from './standalone/LocalPane';
import { RemotePane } from './standalone/RemotePane';
import toast from 'react-hot-toast';

export interface SFTPStandaloneBrowserProps {
  /** Host configuration for SFTP connection */
  host: HostsTable;
  /** Callback to open transfer panel */
  onOpenTransferPanel?: () => void;
}

/**
 * Main SFTP Standalone Browser Component
 */
export const SFTPStandaloneBrowser: React.FC<SFTPStandaloneBrowserProps> = ({
  host,
  onOpenTransferPanel,
}) => {
  const { t } = useTranslation();
  const queryClient = useQueryClient();
  const connectMutation = useSFTPConnect();
  const disconnectMutation = useSFTPDisconnect();
  const addTransfer = useAddTransfer();
  const [localRefreshKey, setLocalRefreshKey] = useState(0);
  const [connectionId, setConnectionId] = useState<string | null>(null);
  const [isConnecting, setIsConnecting] = useState(true);
  const [connectionError, setConnectionError] = useState<string | null>(null);
  const [localPath, setLocalPath] = useState<string>('/');
  const [remotePath, setRemotePath] = useState<string>('/');
  const connectionIdRef = useRef<string | null>(null);

  // Multi-select state (v1.16.0)
  const [selectedLocalFiles, setSelectedLocalFiles] = useState<FileSelection>(new Map());
  const [selectedRemoteFiles, setSelectedRemoteFiles] = useState<FileSelection>(new Map());

  useTransferEvents(
    useCallback(
      (event: TransferProgressEvent) => {
        if (event.status !== 'completed' || event.hostId !== host.id) {
          return;
        }

        if (event.type === 'download') {
          setLocalRefreshKey((key) => key + 1);
          return;
        }
        const activeConnectionId = connectionIdRef.current;
        if (!activeConnectionId) return;

        queryClient.invalidateQueries({
          queryKey: queryKeys.sftpStandalone.files.byConnection(activeConnectionId),
        });
      },
      [host.id, queryClient]
    )
  );

  // Connect on mount - only reconnect when host.id changes
  // biome-ignore lint/correctness/useExhaustiveDependencies: intentionally only reconnect when host.id changes
  useEffect(() => {
    const connect = async () => {
      setIsConnecting(true);
      setConnectionError(null);
      try {
        const connId = await connectMutation.mutateAsync({ hostId: host.id });
        setConnectionId(connId);
        connectionIdRef.current = connId;
      } catch (err) {
        setConnectionError((err as Error).message);
      } finally {
        setIsConnecting(false);
      }
    };
    connect();

    // Cleanup on unmount
    return () => {
      if (connectionIdRef.current) {
        disconnectMutation.mutate(connectionIdRef.current);
      }
    };
  }, [host.id]);

  // Handle upload (local -> remote)
  const handleUpload = useCallback(
    (localFilePath: string, isDirectory: boolean) => {
      if (!connectionId) return;

      const fileName = localFilePath.split('/').pop() || 'file';
      const remoteFilePath = remotePath.endsWith('/')
        ? `${remotePath}${fileName}`
        : `${remotePath}/${fileName}`;

      if (isDirectory) {
        // Add directory transfer (recursive)
        addTransfer.addDirectory.mutate(
          {
            hostId: host.id,
            type: 'upload',
            connectionId,
            localPath: localFilePath,
            remotePath: remoteFilePath,
          },
          {
            onSuccess: () => {
              toast.success(t('transfers.directoryQueued', 'Directory queued for upload'));
              onOpenTransferPanel?.();
            },
            onError: (err: Error) => {
              toast.error(`${t('transfers.queueFailed')}: ${err.message}`);
            },
          }
        );
      } else {
        // Add single file transfer
        addTransfer.addSingle.mutate(
          {
            hostId: host.id,
            type: 'upload',
            localPath: localFilePath,
            remotePath: remoteFilePath,
          },
          {
            onSuccess: () => {
              toast.success(t('transfers.fileQueued'));
              onOpenTransferPanel?.();
            },
            onError: (err: Error) => {
              toast.error(`${t('transfers.queueFailed')}: ${err.message}`);
            },
          }
        );
      }
    },
    [connectionId, remotePath, addTransfer, onOpenTransferPanel, t, host.id]
  );

  // Handle download (remote -> local)
  const handleDownload = useCallback(
    (remoteFilePath: string) => {
      if (!connectionId) return;

      const fileName = remoteFilePath.split('/').pop() || 'file';
      const localFilePath = localPath.endsWith('/')
        ? `${localPath}${fileName}`
        : `${localPath}/${fileName}`;

      addTransfer.addSingle.mutate(
        {
          hostId: host.id,
          type: 'download',
          localPath: localFilePath,
          remotePath: remoteFilePath,
        },
        {
          onSuccess: () => {
            toast.success(t('transfers.fileQueued'));
            onOpenTransferPanel?.();
          },
          onError: (err: Error) => {
            toast.error(`${t('transfers.queueFailed')}: ${err.message}`);
          },
        }
      );
    },
    [connectionId, localPath, addTransfer, onOpenTransferPanel, t, host.id]
  );

  return (
    <div className="flex flex-col h-full bg-background">
      {connectionId && (
        <TransferSelectionBar
          hostId={host.id}
          host={host.label}
          connection={{ kind: 'sftp', id: connectionId }}
          localPath={localPath}
          remotePath={remotePath}
          local={selectedLocalFiles}
          remote={selectedRemoteFiles}
          setLocal={setSelectedLocalFiles}
          setRemote={setSelectedRemoteFiles}
          onQueued={onOpenTransferPanel}
        />
      )}
      {/* Split Panes */}
      <div className="flex-1 flex min-h-0">
        {/* Local Pane */}
        <div className="flex-1 border-r border-border min-w-0">
          <LocalPane
            refreshToken={localRefreshKey}
            currentPath={localPath}
            onPathChange={(path) => {
              setLocalPath(path);
              setSelectedLocalFiles(new Map()); // Clear selection on navigate
            }}
            onFileDragStart={() => {}}
            onDirectoryDragStart={() => {}}
            isDropTarget={!!connectionId}
            onDrop={handleDownload}
            selectedFiles={selectedLocalFiles}
            onSelectionChange={setSelectedLocalFiles}
          />
        </div>

        {/* Remote Pane */}
        <div className="flex-1 min-w-0">
          <RemotePane
            host={host.label}
            connectionId={connectionId}
            isConnecting={isConnecting}
            connectionError={connectionError}
            currentPath={remotePath}
            onPathChange={(path) => {
              setRemotePath(path);
              setSelectedRemoteFiles(new Map()); // Clear selection on navigate
            }}
            onFileDragStart={() => {}}
            onDirectoryDragStart={() => {}}
            isDropTarget={!!connectionId}
            onDrop={handleUpload}
            selectedFiles={selectedRemoteFiles}
            onSelectionChange={setSelectedRemoteFiles}
          />
        </div>
      </div>
    </div>
  );
};

export default SFTPStandaloneBrowser;
