import chalk from "chalk";

/**
 * Logger utility matching bash script output patterns
 * Uses chalk for colored terminal output
 */
export const log = {
  /**
   * [INFO] - Informational messages
   */
  info: (message: string): void => {
    console.log(chalk.cyan("[INFO]"), message);
  },

  /**
   * [ERROR] - Error messages
   */
  error: (message: string): void => {
    console.error(chalk.red("[ERROR]"), message);
  },

  /**
   * [WARN] - Warning messages
   */
  warn: (message: string): void => {
    console.warn(chalk.yellow("[WARN]"), message);
  },

  /**
   * [OK] - Success/passed messages
   */
  ok: (message: string): void => {
    console.log(chalk.green("[OK]"), message);
  },

  /**
   * [FAIL] - Failure messages
   */
  fail: (message: string): void => {
    console.error(chalk.red("[FAIL]"), message);
  },

  /**
   * Print raw output (for SSH command results, etc.)
   */
  raw: (message: string): void => {
    console.log(message);
  },
};

/**
 * Export default logger object
 */
export default log;
