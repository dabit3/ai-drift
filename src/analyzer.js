import { readFileSync, writeFileSync, existsSync, mkdirSync } from 'fs';
import { join, relative, extname } from 'path';
import { glob } from 'glob';
import { createHash } from 'crypto';

const DRIFT_DIR = '.ai-drift';
const BASELINE_FILE = 'baseline.json';

// AI-specific code patterns that indicate potential drift
const AI_PATTERNS = {
  duplicateBlocks: {
    name: 'Duplicate Code Blocks',
    description: 'Similar code patterns that might indicate copy-paste from AI',
    severity: 3
  },
  unusedImports: {
    name: 'Unused Imports',
    description: 'Import statements that are never referenced',
    severity: 2
  },
  oversizedFunctions: {
    name: 'Oversized Functions',
    description: 'Functions that grew beyond maintainable size',
    severity: 3
  },
  deepNesting: {
    name: 'Deep Nesting',
    description: 'Excessive nesting levels indicating complexity',
    severity: 3
  },
  excessiveTryCatch: {
    name: 'Excessive Try-Catch',
    description: 'Overuse of try-catch blocks (AI tends to over-protect)',
    severity: 2
  },
  todoAccumulation: {
    name: 'TODO Accumulation',
    description: 'New TODO/FIXME comments introduced',
    severity: 1
  },
  inconsistentNaming: {
    name: 'Inconsistent Naming',
    description: 'Mixed naming conventions in same file',
    severity: 2
  },
  commentDensity: {
    name: 'Comment Density Change',
    description: 'Unusual increase/decrease in comment ratio',
    severity: 1
  },
  magicNumbers: {
    name: 'Magic Numbers',
    description: 'Hardcoded numeric values without constants',
    severity: 2
  },
  longLines: {
    name: 'Long Lines',
    description: 'Lines exceeding reasonable length',
    severity: 1
  }
};

export async function initBaseline(options) {
  const targetPath = options.path || '.';
  const includePatterns = options.include.split(',').map(p => p.trim());
  const excludePatterns = options.exclude.split(',').map(p => p.trim());
  
  const files = await findFiles(targetPath, includePatterns, excludePatterns);
  
  const baseline = {
    version: 1,
    createdAt: new Date().toISOString(),
    path: targetPath,
    patterns: { include: includePatterns, exclude: excludePatterns },
    files: {},
    metrics: {
      totalFiles: 0,
      totalLines: 0,
      totalComplexity: 0,
      functionCount: 0,
      importCount: 0
    }
  };
  
  for (const file of files) {
    const analysis = analyzeFile(file);
    baseline.files[relative(targetPath, file)] = analysis;
    baseline.metrics.totalFiles++;
    baseline.metrics.totalLines += analysis.lines;
    baseline.metrics.totalComplexity += analysis.complexity;
    baseline.metrics.functionCount += analysis.functions.length;
    baseline.metrics.importCount += analysis.imports.length;
  }
  
  // Save baseline
  const driftDir = join(targetPath, DRIFT_DIR);
  if (!existsSync(driftDir)) {
    mkdirSync(driftDir, { recursive: true });
  }
  
  writeFileSync(join(driftDir, BASELINE_FILE), JSON.stringify(baseline, null, 2));
  
  // Add to gitignore if not present
  const gitignorePath = join(targetPath, '.gitignore');
  if (existsSync(gitignorePath)) {
    const gitignore = readFileSync(gitignorePath, 'utf-8');
    if (!gitignore.includes('.ai-drift')) {
      writeFileSync(gitignorePath, gitignore + '\n.ai-drift/\n');
    }
  }
  
  return {
    fileCount: baseline.metrics.totalFiles,
    totalLines: baseline.metrics.totalLines,
    complexityScore: Math.round(baseline.metrics.totalComplexity / Math.max(baseline.metrics.totalFiles, 1))
  };
}

export async function checkDrift(options) {
  const targetPath = options.path || '.';
  const threshold = parseInt(options.threshold) || 2;
  
  const baseline = loadBaseline(targetPath);
  if (!baseline) {
    throw new Error('No baseline found. Run `ai-drift init` first.');
  }
  
  const files = await findFiles(
    targetPath,
    baseline.patterns.include,
    baseline.patterns.exclude
  );
  
  const issues = [];
  let filesAffected = 0;
  let linesAdded = 0;
  let linesRemoved = 0;
  let currentComplexity = 0;
  
  const currentFiles = new Set();
  
  for (const file of files) {
    const relativePath = relative(targetPath, file);
    currentFiles.add(relativePath);
    
    const currentAnalysis = analyzeFile(file);
    const baselineAnalysis = baseline.files[relativePath];
    currentComplexity += currentAnalysis.complexity;
    
    if (!baselineAnalysis) {
      // New file
      issues.push({
        file: relativePath,
        type: 'newFile',
        severity: 1,
        message: 'New file added since baseline',
        details: `${currentAnalysis.lines} lines, complexity: ${currentAnalysis.complexity}`
      });
      filesAffected++;
      linesAdded += currentAnalysis.lines;
      continue;
    }
    
    // Compare file analyses
    const fileIssues = compareAnalyses(relativePath, baselineAnalysis, currentAnalysis);
    if (fileIssues.length > 0) {
      filesAffected++;
    }
    
    issues.push(...fileIssues.filter(i => i.severity >= threshold));
    
    if (currentAnalysis.lines > baselineAnalysis.lines) {
      linesAdded += currentAnalysis.lines - baselineAnalysis.lines;
    } else {
      linesRemoved += baselineAnalysis.lines - currentAnalysis.lines;
    }
  }
  
  // Check for deleted files
  for (const baselineFile of Object.keys(baseline.files)) {
    if (!currentFiles.has(baselineFile)) {
      issues.push({
        file: baselineFile,
        type: 'deletedFile',
        severity: 1,
        message: 'File deleted since baseline'
      });
      linesRemoved += baseline.files[baselineFile].lines;
    }
  }
  
  // Calculate drift score (0-100)
  const driftScore = calculateDriftScore(issues, {
    baselineComplexity: baseline.metrics.totalComplexity,
    currentComplexity,
    linesAdded,
    linesRemoved,
    filesAffected,
    totalFiles: files.length
  });
  
  return {
    issues,
    driftScore,
    filesAffected,
    linesAdded,
    linesRemoved,
    complexityDelta: currentComplexity - baseline.metrics.totalComplexity,
    baselineDate: baseline.createdAt
  };
}

export async function generateReport(options) {
  const result = await checkDrift({ ...options, threshold: '1' });
  const format = options.format || 'markdown';
  
  if (format === 'json') {
    return JSON.stringify(result, null, 2);
  }
  
  const lines = [];
  
  if (format === 'markdown') {
    lines.push('# AI Drift Report');
    lines.push('');
    lines.push(`Generated: ${new Date().toISOString()}`);
    lines.push(`Baseline: ${result.baselineDate}`);
    lines.push('');
    lines.push('## Summary');
    lines.push('');
    lines.push(`| Metric | Value |`);
    lines.push(`|--------|-------|`);
    lines.push(`| Drift Score | ${result.driftScore}/100 |`);
    lines.push(`| Issues Found | ${result.issues.length} |`);
    lines.push(`| Files Affected | ${result.filesAffected} |`);
    lines.push(`| Lines Added | +${result.linesAdded} |`);
    lines.push(`| Lines Removed | -${result.linesRemoved} |`);
    lines.push(`| Complexity Delta | ${result.complexityDelta > 0 ? '+' : ''}${result.complexityDelta} |`);
    lines.push('');
    
    if (result.issues.length > 0) {
      lines.push('## Issues');
      lines.push('');
      
      const byType = groupByType(result.issues);
      for (const [type, typeIssues] of Object.entries(byType)) {
        lines.push(`### ${AI_PATTERNS[type]?.name || type} (${typeIssues.length})`);
        lines.push('');
        for (const issue of typeIssues) {
          lines.push(`- **${issue.file}**: ${issue.message}`);
          if (issue.details) {
            lines.push(`  - ${issue.details}`);
          }
        }
        lines.push('');
      }
    }
    
    lines.push('## Recommendations');
    lines.push('');
    if (result.driftScore < 20) {
      lines.push('Your codebase is healthy. Keep up the good work!');
    } else if (result.driftScore < 50) {
      lines.push('Consider reviewing the issues above. Focus on:');
      lines.push('- Removing unused imports');
      lines.push('- Breaking down oversized functions');
      lines.push('- Addressing TODO comments');
    } else {
      lines.push('Significant drift detected. Recommended actions:');
      lines.push('1. Run `ai-drift clean` to auto-fix simple issues');
      lines.push('2. Review and refactor oversized functions');
      lines.push('3. Look for duplicate code patterns to consolidate');
      lines.push('4. Consider creating a new baseline after cleanup');
    }
  } else {
    // Plain text format
    lines.push('AI DRIFT REPORT');
    lines.push('===============');
    lines.push('');
    lines.push(`Drift Score: ${result.driftScore}/100`);
    lines.push(`Issues: ${result.issues.length}`);
    lines.push(`Files Affected: ${result.filesAffected}`);
    lines.push(`Lines: +${result.linesAdded} / -${result.linesRemoved}`);
    lines.push('');
    
    for (const issue of result.issues) {
      lines.push(`[${issue.severity}] ${issue.file}: ${issue.message}`);
    }
  }
  
  return lines.join('\n');
}

export async function cleanDrift(options) {
  const targetPath = options.path || '.';
  const dryRun = options.dryRun || false;
  
  const baseline = loadBaseline(targetPath);
  if (!baseline) {
    throw new Error('No baseline found. Run `ai-drift init` first.');
  }
  
  const files = await findFiles(
    targetPath,
    baseline.patterns.include,
    baseline.patterns.exclude
  );
  
  const fixes = [];
  
  for (const file of files) {
    const content = readFileSync(file, 'utf-8');
    let newContent = content;
    const fileFixes = [];
    
    // Fix: Remove unused imports (JavaScript/TypeScript)
    const ext = extname(file);
    if (['.js', '.ts', '.jsx', '.tsx'].includes(ext)) {
      const { fixed, removed } = removeUnusedImports(newContent);
      if (removed.length > 0) {
        newContent = fixed;
        fileFixes.push({
          type: 'unusedImports',
          description: `Removed ${removed.length} unused import(s)`,
          details: removed
        });
      }
      
      // Fix: Remove trailing whitespace
      const trimmed = newContent.replace(/[ \t]+$/gm, '');
      if (trimmed !== newContent) {
        newContent = trimmed;
        fileFixes.push({
          type: 'trailingWhitespace',
          description: 'Removed trailing whitespace'
        });
      }
      
      // Fix: Ensure single newline at end of file
      if (!newContent.endsWith('\n')) {
        newContent += '\n';
        fileFixes.push({
          type: 'eofNewline',
          description: 'Added newline at end of file'
        });
      } else if (newContent.endsWith('\n\n')) {
        newContent = newContent.replace(/\n+$/, '\n');
        fileFixes.push({
          type: 'extraNewlines',
          description: 'Removed extra newlines at end of file'
        });
      }
    }
    
    if (fileFixes.length > 0 && !dryRun) {
      writeFileSync(file, newContent);
    }
    
    for (const fix of fileFixes) {
      fixes.push({
        file: relative(targetPath, file),
        ...fix
      });
    }
  }
  
  return { fixes, dryRun };
}

// Helper functions

function loadBaseline(targetPath) {
  const baselinePath = join(targetPath, DRIFT_DIR, BASELINE_FILE);
  if (!existsSync(baselinePath)) {
    return null;
  }
  return JSON.parse(readFileSync(baselinePath, 'utf-8'));
}

async function findFiles(basePath, includePatterns, excludePatterns) {
  const allFiles = [];
  
  for (const pattern of includePatterns) {
    const files = await glob(pattern, {
      cwd: basePath,
      absolute: true,
      ignore: excludePatterns,
      nodir: true
    });
    allFiles.push(...files);
  }
  
  return [...new Set(allFiles)];
}

function analyzeFile(filePath) {
  const content = readFileSync(filePath, 'utf-8');
  const lines = content.split('\n');
  const ext = extname(filePath);
  
  const analysis = {
    hash: createHash('md5').update(content).digest('hex'),
    lines: lines.length,
    complexity: 0,
    functions: [],
    imports: [],
    todos: [],
    tryCatchCount: 0,
    maxNesting: 0,
    commentLines: 0,
    magicNumbers: [],
    longLines: 0
  };
  
  // Language-specific analysis
  if (['.js', '.ts', '.jsx', '.tsx'].includes(ext)) {
    analyzeJavaScript(content, lines, analysis);
  } else if (ext === '.py') {
    analyzePython(content, lines, analysis);
  } else if (ext === '.go') {
    analyzeGo(content, lines, analysis);
  }
  
  // Common analysis
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i];
    
    // Long lines
    if (line.length > 120) {
      analysis.longLines++;
    }
    
    // TODOs
    if (/\b(TODO|FIXME|HACK|XXX)\b/i.test(line)) {
      analysis.todos.push({ line: i + 1, text: line.trim() });
    }
    
    // Comments
    if (/^\s*(\/\/|#|\/\*)/.test(line)) {
      analysis.commentLines++;
    }
  }
  
  return analysis;
}

function analyzeJavaScript(content, lines, analysis) {
  // Extract imports
  const importRegex = /import\s+(?:(\{[^}]+\})|(\*\s+as\s+\w+)|(\w+))(?:\s*,\s*(?:(\{[^}]+\})|(\w+)))?\s+from\s+['"]([^'"]+)['"]/g;
  let match;
  while ((match = importRegex.exec(content)) !== null) {
    const imported = (match[1] || match[2] || match[3] || '').replace(/[{}\s]/g, '');
    analysis.imports.push({
      source: match[6],
      names: imported.split(',').filter(Boolean)
    });
  }
  
  // Also check require statements
  const requireRegex = /(?:const|let|var)\s+(\{[^}]+\}|\w+)\s*=\s*require\s*\(\s*['"]([^'"]+)['"]\s*\)/g;
  while ((match = requireRegex.exec(content)) !== null) {
    analysis.imports.push({
      source: match[2],
      names: match[1].replace(/[{}\s]/g, '').split(',').filter(Boolean)
    });
  }
  
  // Extract functions
  const funcRegex = /(?:async\s+)?(?:function\s+(\w+)|(?:const|let|var)\s+(\w+)\s*=\s*(?:async\s+)?(?:\([^)]*\)|(\w+))\s*=>)/g;
  while ((match = funcRegex.exec(content)) !== null) {
    const name = match[1] || match[2];
    if (name) {
      const startLine = content.substring(0, match.index).split('\n').length;
      analysis.functions.push({ name, line: startLine });
    }
  }
  
  // Count try-catch
  analysis.tryCatchCount = (content.match(/\btry\s*\{/g) || []).length;
  
  // Calculate nesting depth
  analysis.maxNesting = calculateMaxNesting(content);
  
  // Calculate complexity (simplified cyclomatic)
  const complexityKeywords = ['if', 'else', 'for', 'while', 'case', 'catch', '&&', '\\|\\|', '\\?'];
  for (const keyword of complexityKeywords) {
    const regex = new RegExp(`\\b${keyword}\\b`, 'g');
    analysis.complexity += (content.match(regex) || []).length;
  }
  
  // Detect magic numbers
  const magicRegex = /(?<![\w.])\b(\d{2,})\b(?![\w])/g;
  while ((match = magicRegex.exec(content)) !== null) {
    const num = parseInt(match[1]);
    if (num !== 0 && num !== 1 && num !== 100 && ![10, 16, 32, 64, 128, 256, 512, 1024].includes(num)) {
      analysis.magicNumbers.push({ value: num, position: match.index });
    }
  }
}

function analyzePython(content, lines, analysis) {
  // Extract imports
  const importRegex = /^(?:from\s+(\S+)\s+)?import\s+(.+)$/gm;
  let match;
  while ((match = importRegex.exec(content)) !== null) {
    analysis.imports.push({
      source: match[1] || match[2].split(',')[0].trim(),
      names: match[2].split(',').map(s => s.trim())
    });
  }
  
  // Extract functions
  const funcRegex = /def\s+(\w+)\s*\(/g;
  while ((match = funcRegex.exec(content)) !== null) {
    const startLine = content.substring(0, match.index).split('\n').length;
    analysis.functions.push({ name: match[1], line: startLine });
  }
  
  // Count try-except
  analysis.tryCatchCount = (content.match(/\btry\s*:/g) || []).length;
  
  // Calculate complexity
  const complexityKeywords = ['if', 'elif', 'else', 'for', 'while', 'except', 'and', 'or'];
  for (const keyword of complexityKeywords) {
    const regex = new RegExp(`\\b${keyword}\\b`, 'g');
    analysis.complexity += (content.match(regex) || []).length;
  }
}

function analyzeGo(content, lines, analysis) {
  // Extract imports
  const importRegex = /import\s+(?:\(\s*([\s\S]*?)\s*\)|"([^"]+)")/g;
  let match;
  while ((match = importRegex.exec(content)) !== null) {
    if (match[1]) {
      const imports = match[1].match(/"([^"]+)"/g) || [];
      for (const imp of imports) {
        analysis.imports.push({ source: imp.replace(/"/g, ''), names: [] });
      }
    } else {
      analysis.imports.push({ source: match[2], names: [] });
    }
  }
  
  // Extract functions
  const funcRegex = /func\s+(?:\([^)]+\)\s+)?(\w+)\s*\(/g;
  while ((match = funcRegex.exec(content)) !== null) {
    const startLine = content.substring(0, match.index).split('\n').length;
    analysis.functions.push({ name: match[1], line: startLine });
  }
  
  // Count defers (often overused by AI)
  analysis.tryCatchCount = (content.match(/\bdefer\b/g) || []).length;
  
  // Calculate complexity
  const complexityKeywords = ['if', 'else', 'for', 'switch', 'case', 'select'];
  for (const keyword of complexityKeywords) {
    const regex = new RegExp(`\\b${keyword}\\b`, 'g');
    analysis.complexity += (content.match(regex) || []).length;
  }
}

function calculateMaxNesting(content) {
  let maxNesting = 0;
  let current = 0;
  
  for (const char of content) {
    if (char === '{') {
      current++;
      maxNesting = Math.max(maxNesting, current);
    } else if (char === '}') {
      current = Math.max(0, current - 1);
    }
  }
  
  return maxNesting;
}

function compareAnalyses(file, baseline, current) {
  const issues = [];
  
  // Check if file changed
  if (baseline.hash === current.hash) {
    return issues;
  }
  
  // Lines growth
  const lineGrowth = current.lines - baseline.lines;
  if (lineGrowth > 50) {
    issues.push({
      file,
      type: 'lineGrowth',
      severity: lineGrowth > 200 ? 4 : 3,
      message: `File grew by ${lineGrowth} lines`,
      details: `${baseline.lines} → ${current.lines} lines`
    });
  }
  
  // Complexity increase
  const complexityDelta = current.complexity - baseline.complexity;
  if (complexityDelta > 10) {
    issues.push({
      file,
      type: 'complexityIncrease',
      severity: complexityDelta > 30 ? 4 : 3,
      message: `Complexity increased by ${complexityDelta}`,
      details: `Score: ${baseline.complexity} → ${current.complexity}`
    });
  }
  
  // Deep nesting
  if (current.maxNesting > 5 && current.maxNesting > baseline.maxNesting) {
    issues.push({
      file,
      type: 'deepNesting',
      severity: current.maxNesting > 7 ? 4 : 3,
      message: `Nesting depth increased to ${current.maxNesting}`,
      details: `Was ${baseline.maxNesting}, now ${current.maxNesting}`
    });
  }
  
  // Try-catch proliferation
  const tryCatchDelta = current.tryCatchCount - baseline.tryCatchCount;
  if (tryCatchDelta > 3) {
    issues.push({
      file,
      type: 'excessiveTryCatch',
      severity: 2,
      message: `Added ${tryCatchDelta} new try-catch blocks`,
      details: `Total: ${current.tryCatchCount}`
    });
  }
  
  // New TODOs
  const newTodos = current.todos.length - baseline.todos.length;
  if (newTodos > 0) {
    issues.push({
      file,
      type: 'todoAccumulation',
      severity: 1,
      message: `Added ${newTodos} new TODO/FIXME comment(s)`
    });
  }
  
  // Function count explosion
  const newFunctions = current.functions.length - baseline.functions.length;
  if (newFunctions > 5) {
    issues.push({
      file,
      type: 'functionProliferation',
      severity: 2,
      message: `Added ${newFunctions} new functions`,
      details: `May indicate over-modularization`
    });
  }
  
  // Import growth
  const newImports = current.imports.length - baseline.imports.length;
  if (newImports > 5) {
    issues.push({
      file,
      type: 'importGrowth',
      severity: 2,
      message: `Added ${newImports} new imports`,
      details: `Check for unused imports`
    });
  }
  
  // Long lines increase
  const longLineDelta = current.longLines - baseline.longLines;
  if (longLineDelta > 5) {
    issues.push({
      file,
      type: 'longLines',
      severity: 1,
      message: `${longLineDelta} new lines over 120 characters`
    });
  }
  
  // Magic numbers increase
  const magicDelta = current.magicNumbers.length - baseline.magicNumbers.length;
  if (magicDelta > 3) {
    issues.push({
      file,
      type: 'magicNumbers',
      severity: 2,
      message: `Added ${magicDelta} new magic numbers`,
      details: 'Consider using named constants'
    });
  }
  
  return issues;
}

function calculateDriftScore(issues, metrics) {
  let score = 0;
  
  // Issue severity contributes to score
  for (const issue of issues) {
    score += issue.severity * 3;
  }
  
  // Complexity increase
  if (metrics.currentComplexity > metrics.baselineComplexity) {
    const complexityRatio = metrics.currentComplexity / Math.max(metrics.baselineComplexity, 1);
    score += Math.min((complexityRatio - 1) * 20, 30);
  }
  
  // Files affected ratio
  const affectedRatio = metrics.filesAffected / Math.max(metrics.totalFiles, 1);
  score += affectedRatio * 20;
  
  // Net line growth
  const netGrowth = metrics.linesAdded - metrics.linesRemoved;
  if (netGrowth > 100) {
    score += Math.min(netGrowth / 50, 20);
  }
  
  return Math.min(Math.round(score), 100);
}

function groupByType(issues) {
  return issues.reduce((acc, issue) => {
    if (!acc[issue.type]) acc[issue.type] = [];
    acc[issue.type].push(issue);
    return acc;
  }, {});
}

function removeUnusedImports(content) {
  const removed = [];
  const lines = content.split('\n');
  const newLines = [];
  
  // Simple heuristic: check if imported names are used in the rest of the file
  for (const line of lines) {
    const importMatch = line.match(/^import\s+(?:\{([^}]+)\}|(\w+))\s+from\s+['"]([^'"]+)['"]/);
    
    if (importMatch) {
      const names = (importMatch[1] || importMatch[2] || '')
        .split(',')
        .map(n => n.trim().split(/\s+as\s+/).pop())
        .filter(Boolean);
      
      // Check if any of the imported names are used in the content
      const contentWithoutImports = lines.filter(l => !l.match(/^import\s/)).join('\n');
      
      const unusedNames = names.filter(name => {
        // Check if name appears as a word boundary in the content
        const regex = new RegExp(`\\b${name}\\b`);
        return !regex.test(contentWithoutImports);
      });
      
      if (unusedNames.length === names.length) {
        // All imports unused, remove the line
        removed.push({ line, names });
        continue;
      }
    }
    
    newLines.push(line);
  }
  
  return {
    fixed: newLines.join('\n'),
    removed
  };
}
