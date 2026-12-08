/**
 * Development Seeder
 *
 * Auto-seeds the database in development mode to save time during testing.
 *
 * ⚠️ ONLY RUNS IN DEVELOPMENT MODE
 *
 * What it does:
 * 1. Checks if master password is already set
 * 2. If not: Sets default password "dev123"
 * 3. Unlocks the app automatically
 *
 * This saves time during hot-reload in development mode
 */

import { app } from 'electron';
import { cryptoManager } from '../security/crypto';
import { logger } from '../logger';

// Dev builds only (never in a packaged app); protects nothing but local sample data.
const DEV_MASTER_PASSWORD = 'dev123';

export async function runDevelopmentSeeder(): Promise<void> {
  // Only run in development
  if (app.isPackaged || process.env.NODE_ENV !== 'development') {
    return;
  }
  // The isolated performance launcher provisions only real loopback fixtures via UI.
  if (process.env.OWNSHELL_BENCHMARK === '1') return;

  logger.info('🌱 Development Seeder: Checking if seeding is needed...');

  try {
    // Check if master password is already set
    const isSetup = await cryptoManager.isSetup();

    if (isSetup) {
      logger.info('✓ Development Seeder: Master password already exists, skipping seed');

      // Try to auto-unlock with dev password
      const unlocked = await cryptoManager.unlock(DEV_MASTER_PASSWORD);
      if (unlocked) {
        logger.info('✓ Development Seeder: Auto-unlocked with dev password');
      } else {
        logger.warn('⚠️ Development Seeder: Could not auto-unlock (password changed?)');
      }

      return;
    }

    logger.info('🌱 Development Seeder: No master password found, starting seed...');

    // 1. Initialize master password
    await cryptoManager.initialize(DEV_MASTER_PASSWORD);
    logger.info('✓ Created master password: "dev123"');

    logger.info('✨ Development Seeder: master password set, app unlocked');
  } catch (error) {
    logger.error('❌ Development Seeder failed', error);
  }
}
