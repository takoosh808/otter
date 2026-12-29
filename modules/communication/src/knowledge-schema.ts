const retrievalSql = `
CREATE VIRTUAL TABLE IF NOT EXISTS knowledge_fts USING fts5(terms);
CREATE TABLE IF NOT EXISTS knowledge_vectors(version INTEGER PRIMARY KEY,model TEXT NOT NULL,features TEXT NOT NULL);
`;
export const knowledgeSql = `
CREATE TABLE IF NOT EXISTS knowledge_versions(
version INTEGER PRIMARY KEY,org TEXT NOT NULL,project TEXT NOT NULL,id TEXT NOT NULL,
revision INTEGER NOT NULL,status TEXT NOT NULL,verification TEXT NOT NULL,
actor TEXT NOT NULL,action TEXT NOT NULL,at TEXT NOT NULL,data TEXT NOT NULL,
UNIQUE(org,project,id,revision,status));
CREATE TABLE IF NOT EXISTS knowledge_heads(org TEXT,project TEXT,id TEXT,version INTEGER NOT NULL REFERENCES knowledge_versions(version),PRIMARY KEY(org,project,id));
CREATE TABLE IF NOT EXISTS knowledge_audience(version INTEGER REFERENCES knowledge_versions(version),viewer TEXT,PRIMARY KEY(version,viewer));
CREATE INDEX IF NOT EXISTS knowledge_viewers ON knowledge_audience(viewer,version);
CREATE TABLE IF NOT EXISTS knowledge_owners(version INTEGER REFERENCES knowledge_versions(version),component TEXT,user TEXT,PRIMARY KEY(version,component,user));
CREATE INDEX IF NOT EXISTS knowledge_users ON knowledge_owners(user,version);
CREATE TABLE IF NOT EXISTS knowledge_access(
version INTEGER NOT NULL REFERENCES knowledge_versions(version),reader TEXT NOT NULL,
action TEXT NOT NULL CHECK(action IN ('get_knowledge','search_knowledge','sync_knowledge')),
client TEXT NOT NULL CHECK(client IN ('agent','human')),at TEXT NOT NULL);
CREATE INDEX IF NOT EXISTS knowledge_reads ON knowledge_access(version,reader);
CREATE VIEW IF NOT EXISTS knowledge_visible AS
SELECT v.*,a.viewer FROM knowledge_heads h
JOIN knowledge_versions v ON h.version=v.version AND h.org=v.org AND h.project=v.project AND h.id=v.id
JOIN knowledge_audience a ON a.version=v.version;
${retrievalSql}
`;
