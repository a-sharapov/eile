import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, sep } from 'node:path';
import { type AST, parse } from 'svelte/compiler';

// bun lint принимает JS и TS. Разбор Svelte отделяет оба вида <script> без регулярных
// выражений. Позиции оставляем как в самом компоненте, все скрипты проверяем за один запуск.
const roots = ['src', 'manager/src', 'site', 'packages', 'tests'];
const dir = mkdtempSync(join(tmpdir(), 'eile-lint-'));

try {
  for (const root of roots) {
    for (const path of new Bun.Glob(`${root}/**/*.svelte`).scanSync('.')) {
      const source = await Bun.file(path).text();
      const { instance, module } = parse(source, {
        modern: true,
        filename: path,
      });
      for (const script of [instance, module]) {
        if (script) {
          // ESTree.Program не объявляет позиции, которые добавляет парсер Svelte.
          const { start, end } = script.content as typeof script.content &
            AST.BaseNode;
          if (!(script.start < start && start <= end && end < script.end)) {
            throw new Error(`Invalid script bounds in ${path}`);
          }
          const prefix = source.slice(0, start).replace(/[^\n]/g, ' ');
          const suffix = script === module ? '.module.ts' : '.ts';
          await Bun.write(
            join(dir, path + suffix),
            prefix + source.slice(start, end)
          );
        }
      }
    }
  }

  // Использование переменных, привязки и импорты в разметке видит только Svelte.
  const result = Bun.spawnSync([
    process.execPath,
    'lint',
    '--no-script',
    '--format=unix',
    '--max-warnings=0',
    '--rule',
    '@typescript-eslint/no-unused-vars: off',
    '--rule',
    '@typescript-eslint/consistent-type-imports: off',
    '--rule',
    'prefer-const: off',
    '--rule',
    'no-unassigned-vars: off',
    dir,
  ]);
  process.stdout.write(
    result.stdout
      .toString()
      .replaceAll(dir + sep, '')
      .replace(/\.svelte(?:\.module)?\.ts:/g, '.svelte:')
  );
  process.stderr.write(result.stderr);
  process.exitCode = result.exitCode;
} finally {
  rmSync(dir, { recursive: true, force: true });
}
