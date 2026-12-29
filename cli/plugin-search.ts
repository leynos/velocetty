/** @file Validate npm search responses before the CLI formats them. */
import {z} from 'zod';

const npmPackageSchema = z.object({
  name: z.string(),
  description: z.string().optional().default('')
});
const npmSearchEntrySchema = z.object({package: npmPackageSchema});
const npmSearchResponseSchema = z.object({results: z.array(npmSearchEntrySchema)});

const parseNpmSearchResults = (body: string) => {
  const response = npmSearchResponseSchema.parse(JSON.parse(body));
  return response.results.map(({package: npmPackage}) => ({
    name: npmPackage.name,
    description: npmPackage.description
  }));
};

export type SearchResults = ReturnType<typeof parseNpmSearchResults>;

/** Bind a response reader. Example: searchPlugins(read)('theme') lists matching plugins. */
export const searchPlugins = (read: (url: string) => Promise<string>) => async (pattern?: string) => {
  const URL = `https://api.npms.io/v2/search?q=${
    (pattern && `${pattern}+`) || ''
  }keywords:hyper-plugin,hyper-theme&size=250`;
  return parseNpmSearchResults(await read(URL));
};
