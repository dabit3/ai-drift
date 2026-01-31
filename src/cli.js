#!/usr/bin/env node

import { program } from 'commander';
import chalk from 'chalk';
import ora from 'ora';
import { initBaseline, checkDrift, generateReport, cleanDrift } from './analyzer.js';
import { readFileSync } from 'fs';
import { dirname, join } from 'path';
import { fileURLToPath } from 'url';

const __dirname = dirname(fileURLToPath(import.meta.url));
const pkg = JSON.parse(readFileSync(join(__dirname, '..', 'package.json'), 'utf-8'));

program
  .name('ai-drift')
  .description('Detect code quality degradation during AI-assisted development')
  .version(pkg.version);

program
  .command('init')
  .description('Create a baseline snapshot of current codebase state')
  .option('-p, --path <path>', 'Path to analyze', '.')
  .option('--include <patterns>', 'File patterns to include (comma-separated)', '**/*.{js,ts,jsx,tsx,py,go,rs}')
  .option('--exclude <patterns>', 'File patterns to exclude (comma-separated)', '**/node_modules/**,**/dist/**,**/.git/**,**/build/**,**/__pycache__/**')
  .action(async (options) => {
    const spinner = ora('Creating baseline snapshot...').start();
    try {
      const result = await initBaseline(options);
      spinner.succeed(chalk.green(`Baseline created: ${result.fileCount} files analyzed`));
      console.log(chalk.dim(`  Stored in .ai-drift/baseline.json`));
      console.log(chalk.dim(`  Total lines: ${result.totalLines}`));
      console.log(chalk.dim(`  Complexity score: ${result.complexityScore}`));
    } catch (err) {
      spinner.fail(chalk.red(`Failed to create baseline: ${err.message}`));
      process.exit(1);
    }
  });

program
  .command('check')
  .description('Compare current state to baseline and detect drift')
  .option('-p, --path <path>', 'Path to analyze', '.')
  .option('--json', 'Output as JSON')
  .option('--threshold <number>', 'Minimum severity to report (1-5)', '2')
  .action(async (options) => {
    const spinner = ora('Analyzing code drift...').start();
    try {
      const result = await checkDrift(options);
      spinner.stop();
      
      if (result.issues.length === 0) {
        console.log(chalk.green('\n✓ No significant drift detected\n'));
        return;
      }
      
      if (options.json) {
        console.log(JSON.stringify(result, null, 2));
        return;
      }
      
      console.log(chalk.yellow(`\n⚠ Detected ${result.issues.length} drift issue(s)\n`));
      
      const grouped = groupByFile(result.issues);
      for (const [file, issues] of Object.entries(grouped)) {
        console.log(chalk.cyan(`  ${file}`));
        for (const issue of issues) {
          const severity = getSeverityIcon(issue.severity);
          console.log(`    ${severity} ${issue.message}`);
          if (issue.details) {
            console.log(chalk.dim(`       ${issue.details}`));
          }
        }
        console.log();
      }
      
      console.log(chalk.dim('─'.repeat(50)));
      console.log(`  Drift Score: ${getDriftScoreColor(result.driftScore)}`);
      console.log(`  Files affected: ${result.filesAffected}`);
      console.log(`  Lines changed: +${result.linesAdded} / -${result.linesRemoved}`);
      console.log();
      
      if (result.driftScore > 50) {
        console.log(chalk.yellow('  💡 Consider running `ai-drift clean` to auto-fix some issues'));
      }
    } catch (err) {
      spinner.fail(chalk.red(`Check failed: ${err.message}`));
      process.exit(1);
    }
  });

program
  .command('report')
  .description('Generate a detailed drift report')
  .option('-p, --path <path>', 'Path to analyze', '.')
  .option('-o, --output <file>', 'Output file (default: stdout)')
  .option('--format <format>', 'Output format (text, json, markdown)', 'markdown')
  .action(async (options) => {
    const spinner = ora('Generating drift report...').start();
    try {
      const report = await generateReport(options);
      spinner.stop();
      
      if (options.output) {
        const { writeFileSync } = await import('fs');
        writeFileSync(options.output, report);
        console.log(chalk.green(`Report written to ${options.output}`));
      } else {
        console.log(report);
      }
    } catch (err) {
      spinner.fail(chalk.red(`Report generation failed: ${err.message}`));
      process.exit(1);
    }
  });

program
  .command('clean')
  .description('Auto-fix simple drift issues (unused imports, formatting)')
  .option('-p, --path <path>', 'Path to analyze', '.')
  .option('--dry-run', 'Show what would be fixed without making changes')
  .option('--aggressive', 'Enable aggressive fixes (may change code behavior)')
  .action(async (options) => {
    const spinner = ora('Analyzing fixable issues...').start();
    try {
      const result = await cleanDrift(options);
      spinner.stop();
      
      if (result.fixes.length === 0) {
        console.log(chalk.green('\n✓ No auto-fixable issues found\n'));
        return;
      }
      
      if (options.dryRun) {
        console.log(chalk.yellow(`\nWould fix ${result.fixes.length} issue(s):\n`));
      } else {
        console.log(chalk.green(`\n✓ Fixed ${result.fixes.length} issue(s):\n`));
      }
      
      for (const fix of result.fixes) {
        const icon = options.dryRun ? '○' : '●';
        console.log(`  ${icon} ${chalk.cyan(fix.file)}: ${fix.description}`);
      }
      console.log();
    } catch (err) {
      spinner.fail(chalk.red(`Clean failed: ${err.message}`));
      process.exit(1);
    }
  });

program
  .command('status')
  .description('Show current drift status summary')
  .option('-p, --path <path>', 'Path to analyze', '.')
  .action(async (options) => {
    try {
      const result = await checkDrift({ ...options, threshold: '1' });
      
      console.log(chalk.bold('\n📊 AI Drift Status\n'));
      console.log(`  Drift Score: ${getDriftScoreColor(result.driftScore)}`);
      console.log(`  Issues: ${result.issues.length}`);
      console.log(`  Files affected: ${result.filesAffected}`);
      console.log(`  Complexity delta: ${result.complexityDelta > 0 ? '+' : ''}${result.complexityDelta}`);
      console.log();
      
      if (result.driftScore < 20) {
        console.log(chalk.green('  ✓ Codebase is healthy'));
      } else if (result.driftScore < 50) {
        console.log(chalk.yellow('  ⚠ Some drift detected - consider review'));
      } else {
        console.log(chalk.red('  ✗ Significant drift - cleanup recommended'));
      }
      console.log();
    } catch (err) {
      console.error(chalk.red(`Status check failed: ${err.message}`));
      process.exit(1);
    }
  });

function groupByFile(issues) {
  return issues.reduce((acc, issue) => {
    const file = issue.file || 'general';
    if (!acc[file]) acc[file] = [];
    acc[file].push(issue);
    return acc;
  }, {});
}

function getSeverityIcon(severity) {
  const icons = {
    1: chalk.dim('○'),
    2: chalk.blue('●'),
    3: chalk.yellow('●'),
    4: chalk.red('●'),
    5: chalk.bgRed.white('●')
  };
  return icons[severity] || icons[2];
}

function getDriftScoreColor(score) {
  if (score < 20) return chalk.green(`${score}/100`);
  if (score < 50) return chalk.yellow(`${score}/100`);
  return chalk.red(`${score}/100`);
}

program.parse();
