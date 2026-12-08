const fs = require('node:fs');
const dotenv = require('dotenv');

function serializeEnv(values) {
  return Object.entries(values)
    .map(([key, input]) => {
      if (!/^[A-Za-z_][A-Za-z0-9_]*$/.test(key))
        throw new Error('ENV_KEY_INVALID');
      const value = String(input);
      // dotenv is not a JSON parser: double quotes expand literal \\r/\\n,
      // and JSON escaping would also change quotes and other backslashes.
      for (const quote of ["'", '"']) {
        if (value.includes(quote) || value.includes('\0')) continue;
        const line = `${key}=${quote}${value}${quote}\n`;
        if (dotenv.parse(line)[key] === value) return line;
      }
      // Never silently alter credentials or include their values in errors.
      throw new Error('ENV_VALUE_NOT_REPRESENTABLE');
    })
    .join('');
}

function writeEnv(file, values) {
  fs.writeFileSync(file, serializeEnv(values), { mode: 0o600, flag: 'wx' });
}

module.exports = { serializeEnv, writeEnv };
