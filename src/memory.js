const fs = require('fs');
const path = require('path');

const memoryFile = path.join(__dirname, '..', 'memory.json');

async function saveMemory(data) {
  let existing = [];

  if (fs.existsSync(memoryFile)) {
    try {
      const raw = fs.readFileSync(memoryFile, 'utf8');
      existing = JSON.parse(raw);
      if (!Array.isArray(existing)) existing = [];
    } catch {
      existing = [];
    }
  }

  existing.push(data);

  fs.writeFileSync(memoryFile, JSON.stringify(existing, null, 2), 'utf8');
}

module.exports = { saveMemory };