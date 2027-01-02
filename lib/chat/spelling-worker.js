import nspell from "nspell";
import { correctComposerText } from "./composer-complete";
import { unambiguousSuggestion } from "./spelling";

let checker;
const cache = new Map();

async function dictionary() {
    if (!checker) checker = Promise.all([
        fetch("/dictionaries/en.aff").then((response) => { if (!response.ok) throw new Error("dictionary unavailable"); return response.text(); }),
        fetch("/dictionaries/en.dic").then((response) => { if (!response.ok) throw new Error("dictionary unavailable"); return response.text(); }),
    ]).then(([aff, dic]) => nspell(aff, dic));
    return checker;
}

self.onmessage = async ({ data }) => {
    try {
        const spell = await dictionary();
        let checked = 0;
        const result = correctComposerText(data.text, (word) => {
            if (spell.correct(word)) return null;
            if (cache.has(word)) return cache.get(word);
            if (++checked > 100) return null;
            const suggestion = unambiguousSuggestion(spell, word);
            if (cache.size > 2000) cache.clear();
            cache.set(word, suggestion);
            return suggestion;
        });
        self.postMessage({ id: data.id, text: data.text, result });
    } catch {
        self.postMessage({ id: data.id, text: data.text, result: null });
    }
};
