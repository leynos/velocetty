/** @file Present named command results and progress in the invoking terminal. */
import chalk from 'chalk';
import _columnify from 'columnify';
import ora from 'ora';
import type {CommandMessage} from './plugin-command';
import type {SearchResults} from './plugin-search';

const columnify = (data: {name: string; description: string}[]) => {
  const maxNameLength = Math.max(...data.map((entry) => entry.name.length), 0);
  const descriptionWidth = process.stdout.columns - maxNameLength - 1;
  return _columnify(data, {
    showHeaders: false,
    config: {
      description: {
        maxWidth: descriptionWidth
      },
      name: {
        dataTransform: (nameValue) => chalk.green(nameValue)
      }
    }
  }).replaceAll(/\s+$/gm, ''); // remove padding from the end of all lines
};

export const commandOutput = {
  message: ({kind, text}: CommandMessage) => {
    if (kind === 'success') {
      console.log(chalk.green(text));
    } else if (kind === 'warning') {
      console.log(chalk.red(text));
    } else {
      console.log(text);
    }
  },
  failed: (error: unknown) => console.error(chalk.red(String(error))),
  reportError: (message: string) => console.error(chalk.red(message)),
  searching: () => ora('Searching').start(),
  showResults: (entries: SearchResults) => console.log(columnify(entries)),
  noResults: (query: string) => {
    console.error(chalk.red(`Your search '${query}' did not match any plugins`));
    console.error(`${chalk.red('Try')} ${chalk.green('hyper ls-remote')}`);
  },
  failSearch: (error: unknown) => {
    console.error(chalk.red(String(error)));
  }
};
