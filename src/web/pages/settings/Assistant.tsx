import { Field, SecretInput, Toggle } from '../../components/ui';
import { useSettingsSection } from '../../lib/settings';
import { SaveBar } from './SaveBar';
import { TestButton } from './TestButton';

const MODELS = [
  { id: 'claude-opus-5-5', label: 'Claude Opus 5.5 (best answers)' },
  { id: 'claude-sonnet-5-5', label: 'Claude Sonnet 5.5 (half the cost, still very good)' },
  { id: 'claude-haiku-5-5', label: 'Claude Haiku 5.5 (cheapest and fastest)' },
];

export function AssistantSettings() {
  const s = useSettingsSection('assistant');
  if (s.loading) return null;
  const v = s.values;
  return (
    <div className="max-w-2xl space-y-6">
      <section className="card space-y-4">
        <div className="flex items-center gap-3">
          <img src="/logo-128.png" alt="" className="h-12 w-12" />
          <div>
            <h2 className="font-semibold">Buster, the Cinemask assistant</h2>
            <p className="text-sm text-muted">A chat helper for picking something to watch, requesting titles and sorting out stuck imports.</p>
          </div>
        </div>
        <p className="text-sm text-muted">
          Buster can only do what the person chatting could do themselves, using their own permissions. Anything that changes something (a request, an import, a search, deleting a file) waits for them to click
          Confirm. Chats are private to each person.
        </p>
        <Toggle label="Turn on Buster" checked={v.enabled} onChange={(x) => s.set('enabled', x)} />
        <Field label="Who can chat">
          <select className="input" value={v.minRole} onChange={(e) => s.set('minRole', e.target.value)}>
            <option value="user">Everyone</option>
            <option value="manager">Managers and admins</option>
            <option value="admin">Admins only</option>
          </select>
        </Field>
        <Field label="AI provider">
          <select className="input" value={v.provider} onChange={(e) => s.set('provider', e.target.value)}>
            <option value="anthropic">Claude (Anthropic API)</option>
            <option value="ollama">Ollama (a model on your own network)</option>
          </select>
        </Field>
        {v.provider === 'anthropic' ? (
          <>
            <Field label="Anthropic API key" hint="Create one at platform.claude.com → API keys. It's stored encrypted and never sent to browsers. Usage is billed to that account, usually a few cents per chat.">
              <SecretInput isSet={s.secretsSet['anthropicApiKey']!} value={s.secrets['anthropicApiKey']} onChange={(x) => s.setSecret('anthropicApiKey', x)} />
            </Field>
            <Field label="Model">
              <select className="input" value={v.anthropicModel} onChange={(e) => s.set('anthropicModel', e.target.value)}>
                {MODELS.map((m) => (
                  <option key={m.id} value={m.id}>
                    {m.label}
                  </option>
                ))}
              </select>
            </Field>
          </>
        ) : (
          <>
            <Field label="Ollama address" hint="Where Ollama listens, such as http://192.168.1.20:11434. Free and private, but local models are weaker at multi-step jobs like fixing imports.">
              <input className="input" value={v.ollamaUrl} onChange={(e) => s.set('ollamaUrl', e.target.value.trim())} placeholder="http://ollama:11434" />
            </Field>
            <Field label="Model" hint="A model that supports tool calling, pulled on that server, e.g. qwen3:8b or llama3.1:8b.">
              <input className="input" value={v.ollamaModel} onChange={(e) => s.set('ollamaModel', e.target.value.trim())} />
            </Field>
          </>
        )}
        <TestButton service="assistant" endpoint="/api/assistant/test" beforeTest={s.save} />
        <SaveBar onSave={s.save} saving={s.saving} message={s.message} />
      </section>
    </div>
  );
}
