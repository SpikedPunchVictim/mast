import { project, mast, ask } from './lib.mjs';
const r=project({'doc.md':'# Обзор\n\nРасчёт цены товара\n\n# 価格 計算\n\nテスト\n\n# Größe ändern\n\nDie Größe wird geprüft\n\n# plain words\n\nnothing\n','a.ts':'/** Größe berechnen */\nexport function größe() { return "Straße"; }\n// цена\nexport function size() {}\n'});
mast(r,'index');for(const q of ['цены','Расчёт цены товара','価格','Größe','größe','Größe ändern','Straße','geprüft','plain','Größe plain'])console.log(q.padEnd(20),JSON.stringify(ask(r,'mast_search',{query:q}).results?.map(x=>`${x.file_path}:${x.start_line??x.line}`)));
