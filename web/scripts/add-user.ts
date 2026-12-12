import { loadConfig } from "@kosha/config";
import { createUser, DuplicateUserError, UserInputError } from "../src/lib/users";
import { getPool } from "../src/lib/pool";

function arg(name: string): string | undefined {
  const index = process.argv.indexOf(`--${name}`);
  return index === -1 ? undefined : process.argv[index + 1];
}

// `web/package.json` has no "type": "module", so tsx compiles this as CJS: top-level await is a
// hard error. Everything lives inside main(), and the call is not awaited at top level either.
async function main(): Promise<void> {
  const email = arg("email");
  const name = arg("name");
  const entity = arg("entity");
  if (!email || !name || !entity) {
    console.error('usage: add-user --email x@zosma.ai --name "X Y" --entity x');
    process.exitCode = 2;
    return;
  }

  const cfg = loadConfig(process.cwd(), process.env);
  const pool = getPool();
  try {
    const user = await createUser(
      pool,
      { email, name, entity },
      { allowedDomains: cfg.allowedDomains, agentNames: cfg.agentNames },
    );
    console.log(`created ${user.email} as entity ${user.entity} (${user.id})`);
  } catch (error) {
    if (error instanceof UserInputError || error instanceof DuplicateUserError) {
      console.error(`add-user: ${error.message}`);
      process.exitCode = 1;
    } else {
      throw error;
    }
  } finally {
    await pool.end();
  }
}

void main().catch((error) => {
  console.error(error);
  process.exitCode = 1;
});