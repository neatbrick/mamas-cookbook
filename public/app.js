(() => {
  const $ = id => document.getElementById(id);
  const decodeEntities = value => {
    const text = String(value ?? '');
    if (!/&(?:#\d+|#x[\da-f]+|[a-z][\da-z]+);/i.test(text)) return text;
    const textarea = document.createElement('textarea');
    textarea.innerHTML = text;
    return textarea.value.replace(/\u00a0/g, ' ');
  };
  const escapeHtml = value => decodeEntities(value).replace(/[&<>"']/g, c => ({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));
  const uid = () => (crypto.randomUUID ? crypto.randomUUID() : `${Date.now()}-${Math.random().toString(36).slice(2)}`);
  let recipes = [], currentId = null, page = 'recipes', supabase = null, user = null, syncEnabled = false;
  const localKey = 'recipe-keeper-recipes-v1';
  const deletedKey = 'recipe-keeper-deleted-v1';
  let deletedIds = new Set();
  try { deletedIds = new Set(JSON.parse(localStorage.getItem(deletedKey) || '[]')); } catch {}
  const rememberDeleted = id => { deletedIds.add(id); localStorage.setItem(deletedKey, JSON.stringify([...deletedIds])); };
  const forgetDeleted = id => { deletedIds.delete(id); localStorage.setItem(deletedKey, JSON.stringify([...deletedIds])); };
  let syncGeneration = 0;
  try { recipes = JSON.parse(localStorage.getItem(localKey) || '[]'); if (!Array.isArray(recipes)) recipes = []; } catch { recipes = []; }
  if (window.RECIPE_KEEPER_CONFIG?.supabaseUrl && window.RECIPE_KEEPER_CONFIG?.supabaseAnonKey && window.supabase?.createClient) {
    supabase = window.supabase.createClient(window.RECIPE_KEEPER_CONFIG.supabaseUrl, window.RECIPE_KEEPER_CONFIG.supabaseAnonKey);
    supabase.auth.getSession().then(({data}) => { user = data.session?.user || null; if (user) syncCloud(); updateAccountUI(); });
    supabase.auth.onAuthStateChange((_event, session) => { user = session?.user || null; if (user) syncCloud(); else { syncEnabled = false; recipes = []; render(); } updateAccountUI(); });
  }
  function updateAccountUI() {
    const name = user?.user_metadata?.full_name || user?.user_metadata?.name || user?.email || '';
    const fullName = String(user?.user_metadata?.full_name || user?.user_metadata?.name || '').trim();
    const parts = fullName.split(/\s+/).filter(Boolean);
    const initials = parts.length >= 2 ? (parts[0][0] + parts[parts.length - 1][0]) : parts.length === 1 ? parts[0].slice(0, 2) : String(user?.email || '?').slice(0, 2);
    $('accountBtn').textContent = user ? initials.toLocaleUpperCase() : 'Sign in';
    $('accountBtn').classList.toggle('avatar-button', !!user);
    $('accountBtn').setAttribute('aria-label', user ? 'Open profile for ' + name : 'Sign in');
    $('accountBtn').title = user ? name : 'Sign in';
    $('profilePanel').classList.toggle('hidden', !user);
    $('loginPanel').classList.toggle('hidden', !!user);
    $('profileName').textContent = name;
    $('profileEmail').textContent = user?.email || '';
  }
  function toast(message) { $('toast').textContent = message; $('toast').classList.remove('hidden'); clearTimeout(toast.timer); toast.timer = setTimeout(() => $('toast').classList.add('hidden'), 2800); }
  function persist() { localStorage.setItem(localKey, JSON.stringify(recipes)); render(); if (user && syncEnabled) syncOne(currentId).catch(e => console.warn('Cloud sync:', e.message)); }
  async function syncOne(id) {
    const r = recipes.find(x => x.id === id); if (!r || !user || !supabase) return;
    const { error } = await supabase.from('recipes').upsert({ id: r.id, user_id: user.id, recipe: r, updated_at: new Date().toISOString() });
    if (error) throw error;
  }
  async function syncCloud() {
    if (!supabase || !user) return;
    const generation = ++syncGeneration;
    const activeUser = user;
    $('authStatus').textContent = 'Syncing your cookbook…';
    const { data, error } = await supabase.from('recipes').select('recipe,updated_at').eq('user_id', activeUser.id).order('updated_at', {ascending:false});
    if (error) { $('authStatus').textContent = error.message; return; }
    if (generation !== syncGeneration || user?.id !== activeUser.id) return;
    // Tombstones prevent deleted recipes from returning during cloud/local merging.
    const pendingDeletes = [...deletedIds];
    if (pendingDeletes.length) {
      const { error: deleteError } = await supabase.from('recipes').delete().eq('user_id', activeUser.id).in('id', pendingDeletes);
      if (deleteError) console.warn('Pending recipe deletion:', deleteError.message);
      else pendingDeletes.forEach(forgetDeleted);
    }
    if (generation !== syncGeneration || user?.id !== activeUser.id) return;
    const cloud = (data || []).map(row => row.recipe).filter(r => r && !deletedIds.has(r.id) && !pendingDeletes.includes(r.id));
    const map = new Map(cloud.map(r => [r.id, r]));
    for (const local of recipes) if (!map.has(local.id) && !deletedIds.has(local.id) && !pendingDeletes.includes(local.id)) map.set(local.id, local);
    recipes = [...map.values()]; localStorage.setItem(localKey, JSON.stringify(recipes)); syncEnabled = true;
    for (const r of recipes) {
      if (generation !== syncGeneration || user?.id !== activeUser.id) return;
      if (deletedIds.has(r.id)) continue;
      try { await syncOne(r.id); } catch (e) { console.warn(e.message); }
    }
    if (generation !== syncGeneration || user?.id !== activeUser.id) return;
    $('authStatus').textContent = `Signed in as ${user.email}`; render();
  }
  function setPage(next) {
    page = next;
    ['recipes','favorites','import','detail','kitchen','legacy','shopping'].forEach(p => $(`page-${p}`).classList.toggle('hidden', p !== next));
    document.querySelectorAll('[data-page]').forEach(b => b.classList.toggle('active', b.dataset.page === next));
    if (['recipes','favorites','kitchen','legacy','shopping'].includes(next)) render();
    window.scrollTo({top:0, behavior:'smooth'});
  }
  const validPhoto = value => typeof value === 'string' && (/^https?:\/\//i.test(value) || /^data:image\/jpeg;base64,[A-Za-z0-9+/]+=*$/.test(value));
  async function readRecipePhoto(file) {
    if (!file || file.size > 20*1024*1024) throw Error('Choose a photo smaller than 20 MB.');
    const url=URL.createObjectURL(file);
    try {
      const img=new Image(); img.src=url; await img.decode();
      const scale=Math.min(1,800/Math.max(img.naturalWidth,img.naturalHeight));
      const c=document.createElement('canvas'); c.width=Math.max(1,Math.round(img.naturalWidth*scale)); c.height=Math.max(1,Math.round(img.naturalHeight*scale));
      const ctx=c.getContext('2d'); ctx.fillStyle='#fff';ctx.fillRect(0,0,c.width,c.height);ctx.drawImage(img,0,0,c.width,c.height);
      let result=c.toDataURL('image/jpeg',.72);
      if(result.length>350000) result=c.toDataURL('image/jpeg',.45);
      if(result.length>350000) throw Error('Photo is too large after compression.');
      return result;
    } finally {URL.revokeObjectURL(url);}
  }
  async function commitEdit(r, changes) {
    const previous={...r}; Object.assign(r,changes);
    try {localStorage.setItem(localKey,JSON.stringify(recipes));}
    catch(e){Object.assign(r,previous);throw Error('Device storage is full. Changes were not saved.');}
    render();
    if(user && supabase) {
      try {await syncOne(r.id);} catch(e){toast('Saved on this device; cloud sync failed.');return;}
    }
    toast('Recipe updated.');
  }
  function editRecipe(r) {
    const fields=[['title','Recipe name'],['description','Description'],['prepTime','Prep time'],['cookTime','Cook time'],['totalTime','Total time'],['servings','Base servings (for the ingredient quantities below)']];
    $('detail').innerHTML='<div class="panel"><h2>Edit recipe</h2><form id="editRecipeForm">'+fields.map(([key,label])=>'<label class="label" for="edit-'+key+'">'+label+'</label><input class="field" id="edit-'+key+'" '+(key==='title'?'required':'')+' value="'+escapeHtml(r[key]||'')+'">').join('')+'<label class="label" for="editIngredients">Ingredients (one per line)</label><textarea class="field" id="editIngredients" rows="9" required></textarea><label class="label" for="editSteps">Instructions (one per line)</label><textarea class="field" id="editSteps" rows="10" required></textarea><div style="display:flex;gap:8px;flex-wrap:wrap;margin-top:12px"><button class="btn primary" type="submit">Save changes</button><button class="btn ghost" type="button" id="cancelEdit">Cancel</button></div></form></div>';
    $('editIngredients').value=(r.ingredients||[]).map(x=>x.name||x).join('\n');
    $('editSteps').value=(r.instructions||[]).join('\n');
    $('cancelEdit').onclick=()=>showDetail(r.id);
    $('editRecipeForm').onsubmit=async e=>{
      e.preventDefault();const changes=Object.fromEntries(fields.map(([key])=>[key,$('edit-'+key).value.trim()]));
      const lines=id=>$(id).value.split(/\r?\n/).map(x=>x.trim()).filter(Boolean);
      changes.ingredients=lines('editIngredients').map(name=>({name,checked:(r.ingredients||[]).some(x=>x.name===name&&x.checked)}));
      changes.instructions=lines('editSteps');
      if(!changes.title||!changes.ingredients.length||!changes.instructions.length)return toast('Enter a name, ingredients and instructions.');
      const button=e.target.querySelector('[type=submit]');button.disabled=true;
      try {await commitEdit(r,changes);servingChoices.delete(r.id);if(currentId===r.id&&page==='detail')showDetail(r.id);}
      catch(error){toast(error.message);button.disabled=false;}
    };
    window.scrollTo({top:0,behavior:'smooth'});
  }
  function card(r) {
    const image = validPhoto(r.image) ? `<img src="${escapeHtml(r.image)}" alt="" loading="lazy" onerror="this.remove()">` : '🍲';
    return `<article class="recipe" data-open="${escapeHtml(r.id)}"><div class="recipe-image">${image}</div><div class="recipe-body"><div class="recipe-title">${escapeHtml(r.title)}</div><div class="meta">⏱ ${escapeHtml(r.totalTime || [r.prepTime,r.cookTime].filter(Boolean).join(' prep · ') || 'Time not specified')}</div><div class="recipe-sub"><span>${(r.ingredients||[]).length} ingredients · ${(r.instructions||[]).length} steps</span><span>${r.favorite ? '♥' : '♡'}</span></div></div></article>`;
  }
  function render() {
    if(page==='shopping')renderShopping(); if(page==='kitchen')renderKitchen(); if(page==='legacy')renderLegacy();
    $('count').textContent = recipes.length;
    const query = $('search').value.trim().toLowerCase();
    const filtered = recipes.filter(r => (r.title || '').toLowerCase().includes(query));
    $('recipeGrid').innerHTML = filtered.map(card).join('');
    $('empty').classList.toggle('hidden', recipes.length > 0);
    if (recipes.length && !filtered.length) $('recipeGrid').innerHTML = '<p class="muted small">No recipes match your search.</p>';
    const favorites = recipes.filter(r => r.favorite);
    $('favoriteGrid').innerHTML = favorites.length ? favorites.map(card).join('') : '<p class="muted small">No favorites yet. Open a recipe and tap the heart to save it here.</p>';
  }


  const pantryKey=()=> 'mamas-kitchen-v1:'+ (user?.id||'guest');

  function shoppingKey(){return 'mamas-shopping-v1:'+(user?.id||'guest')}
  function shoppingItems(){try{const v=JSON.parse(localStorage.getItem(shoppingKey())||'[]');return Array.isArray(v)?v:[]}catch{return []}}
  function saveShopping(items){try{localStorage.setItem(shoppingKey(),JSON.stringify(items));if(page==='shopping')renderShopping();return true}catch{toast('Could not save shopping list.');return false}}
  function addShopping(lines,source='',store=''){
    const items=shoppingItems();
    const added=lines.map(x=>String(x).trim()).filter(Boolean).map(name=>({name,source,store:store.trim().slice(0,100),checked:false}));
    if(!added.length){toast('No ingredients to add.');return}
    if(saveShopping(items.concat(added)))toast(added.length+' item'+(added.length===1?'':'s')+' added to Shopping List.');
  }
  function compareShopping(a,b){
    const as=String(a.store||'').trim(),bs=String(b.store||'').trim();
    return Number(!!a.checked)-Number(!!b.checked)||Number(!as)-Number(!bs)||as.localeCompare(bs,'en',{sensitivity:'base'});
  }
  function renderShopping(){
    const root=$('shoppingItems');if(!root)return;
    const items=shoppingItems(),done=items.filter(x=>x.checked).length;
    $('shoppingSummary').textContent=items.length?done+' of '+items.length+' purchased':'Your shopping list is empty.';
    root.innerHTML=items.map((x,i)=>({x,i})).sort((a,b)=>compareShopping(a.x,b.x)).map(({x,i})=>'<div class="shopping-row '+(x.checked?'shopping-done':'')+'"><label><input type="checkbox" data-shop-check="'+i+'" '+(x.checked?'checked':'')+'><span><strong>'+escapeHtml(x.name)+'</strong>'+(x.source?'<small>'+escapeHtml(x.source)+'</small>':'')+'</span></label><input class="shopping-store" type="text" maxlength="100" data-shop-store="'+i+'" aria-label="Store for '+escapeHtml(x.name)+'" placeholder="Add store" value="'+escapeHtml(x.store||'')+'"><button type="button" class="shopping-remove" data-shop-remove="'+i+'" aria-label="Remove item">×</button></div>').join('')||'<p class="muted">Add groceries manually or send ingredients from a recipe.</p>';
    root.querySelectorAll('[data-shop-store]').forEach(b=>{b.onchange=()=>{const i=Number(b.dataset.shopStore);items[i].store=b.value.slice(0,100);saveShopping(items)};b.onkeydown=e=>{if(e.key==='Enter'){e.preventDefault();b.blur()}}});
    root.querySelectorAll('[data-shop-check]').forEach(b=>b.onchange=()=>{items[Number(b.dataset.shopCheck)].checked=b.checked;saveShopping(items)});
    root.querySelectorAll('[data-shop-remove]').forEach(b=>b.onclick=()=>{items.splice(Number(b.dataset.shopRemove),1);saveShopping(items)});
    $('shoppingClear').disabled=!done;
    $('shoppingClearAll').disabled=!items.length;
    $('shoppingCopy').disabled=!items.length;
  }
  $('shoppingForm')?.addEventListener('submit',e=>{e.preventDefault();const field=$('shoppingName');if(field.value.trim()){addShopping([field.value],'',$('shoppingStore').value);field.value='';field.focus()}});
  $('shoppingClearAll')?.addEventListener('click',()=>{if(shoppingItems().length&&confirm('Clear your entire shopping list? This removes all items, including those not yet purchased.')){if(saveShopping([]))toast('Shopping list cleared.')}});
  $('shoppingClear')?.addEventListener('click',()=>saveShopping(shoppingItems().filter(x=>!x.checked)));
  $('shoppingCopy')?.addEventListener('click',async()=>{const list=shoppingItems().filter(x=>!x.checked).sort(compareShopping).map(x=>'• '+x.name+(x.store?' — '+x.store.trim():'' )).join('\n');if(!list){toast('All items are purchased.');return}try{await navigator.clipboard.writeText(list);toast('Shopping list copied.')}catch{window.prompt('Copy your shopping list:',list)}});

  function pantry(){try{return JSON.parse(localStorage.getItem(pantryKey())||'[]')}catch{return []}}
  function savePantry(items){try{localStorage.setItem(pantryKey(),JSON.stringify(items));renderKitchen();return true}catch{toast('Could not save kitchen inventory.');return false}}
  function ingredientWords(value){
    return String(value||'').toLowerCase().normalize('NFKD').replace(/[\u0300-\u036f]/g,'').replace(/\([^)]*\)/g,' ').replace(/\b(?:cups?|tbsp|tsp|tablespoons?|teaspoons?|grams?|kg|mg|g|ml|litres?|ounces?|oz|lbs?|pounds?|cloves?|pinch|chopped|diced|minced|sliced|fresh|large|small|medium|to taste|of|optional|divided)\b/g,' ').replace(/[^a-z ]/g,' ').trim().split(/\s+/).filter(Boolean).map(x=>x==='tomatoes'?'tomato':x==='potatoes'?'potato':x.length>3&&x.endsWith('s')&&!x.endsWith('ss')?x.slice(0,-1):x);
  }
  function renderKitchen(){
    const items=pantry(), today=new Date().toLocaleDateString('en-CA');
    $('kitchenItems').innerHTML=items.length?'<div class="inventory-summary">'+items.length+' ingredient'+(items.length===1?'':'s')+' in your kitchen</div><div class="inventory-groups">'+['Fridge','Freezer','Pantry'].map(cat=>{const group=items.filter(x=>x.category===cat);return '<section class="inventory-group"><div class="inventory-heading"><span class="inventory-symbol" aria-hidden="true">'+({Fridge:'▤',Freezer:'❄',Pantry:'▦'}[cat])+'</span><h3>'+cat+'</h3><span class="inventory-count">'+group.length+'</span></div>'+(group.length?group.map(x=>'<div class="kitchen-item"><div class="inventory-name"><strong>'+escapeHtml(x.name)+'</strong>'+(x.expiry?'<div class="muted small">Use by '+escapeHtml(x.expiry)+(x.expiry<today?' · past date':'')+'</div>':'')+'</div><button type="button" class="inventory-remove" data-pantry-remove="'+escapeHtml(x.id)+'" aria-label="Remove '+escapeHtml(x.name)+'" title="Remove ingredient"><span aria-hidden="true">×</span></button></div>').join(''):'<p class="inventory-empty">No ingredients yet</p>')+'</section>'}).join('')+'</div>':'<p class="muted">Add ingredients you have at home.</p>';
    const available=items.filter(x=>!x.expiry||x.expiry>=today).map(x=>ingredientWords(x.name));
    const matches=recipes.map(r=>{const needs=(r.ingredients||[]).map(x=>x.name||x);const missing=needs.filter(n=>{const words=ingredientWords(n);return !words.length||!available.some(p=>p.length&&words.every(t=>p.includes(t)))});return {r,missing,score:needs.length?Math.round(100*(needs.length-missing.length)/needs.length):0}}).filter(x=>x.score>0).sort((a,b)=>b.score-a.score);
    $('discoverIntro').textContent=matches.some(x=>x.score===100)?'Want something different? Discover new meals using your inventory.':'No complete match in your cookbook? Discover something new.';
    $('kitchenMatches').innerHTML=matches.length?matches.map(({r,missing,score})=>'<button class="kitchen-match" data-open="'+escapeHtml(r.id)+'"><strong>'+escapeHtml(r.title)+'</strong><span>'+score+'% ingredient match</span><div class="progress"><span style="width:'+score+'%"></span></div><small>'+escapeHtml(missing.length?'Check or buy: '+missing.join(', '):'All ingredient names matched — check quantities.')+'</small></button>').join(''):'<p class="muted">No matching recipes yet. Add more ingredients or save recipes.</p>';
  }
  function renderLegacy(){
    const list=recipes.filter(r=>r.legacy);
    $('legacyGrid').innerHTML=list.length?list.map(r=>'<article class="panel"><h2>'+escapeHtml(r.title)+'</h2><p class="muted">'+escapeHtml(r.legacy.from||'Family recipe')+'</p><p class="legacy-story">'+escapeHtml(r.legacy.story||'')+'</p><button class="btn ghost" data-open="'+escapeHtml(r.id)+'">View recipe</button></article>').join(''):'<p class="muted">Preserve your first family recipe below.</p>';
    $('legacySelect').replaceChildren(new Option('Choose a saved recipe',''),...recipes.map(r=>new Option(r.title,r.id)));
  }
  function editLegacy(r){
    setPage('detail');currentId=r.id;
    const legacy=r.legacy||{};
    $('detail').innerHTML='<div class="panel"><h2>Family Legacy</h2><p>'+escapeHtml(r.title)+'</p><form id="legacyForm"><label class="label" for="legacyFrom">Passed down from</label><input class="field" id="legacyFrom" maxlength="150"><label class="label" for="legacyStory">Family story or memories</label><textarea class="field" id="legacyStory" rows="6" maxlength="5000"></textarea><label class="label" for="legacyPhotos">Original recipe card photos (up to 3 total)</label><input class="field" type="file" id="legacyPhotos" accept="image/*" multiple><p class="muted small">Photos are compressed copies. Keep your original files.</p><div id="legacyPreview"></div><button class="btn primary" type="submit">Save family recipe</button> <button class="btn ghost" type="button" id="legacyCancel">Cancel</button></form></div>';
    $('legacyFrom').value=legacy.from||'';$('legacyStory').value=legacy.story||'';
    let photos=(legacy.photos||[]).filter(validPhoto).slice(0,3);
    const preview=()=>{$('legacyPreview').innerHTML=photos.map((p,i)=>'<div class="legacy-photo"><img src="'+escapeHtml(p)+'" alt="Original recipe card"><button type="button" class="btn ghost" data-remove-legacy="'+i+'">Remove</button></div>').join('');$('legacyPreview').querySelectorAll('[data-remove-legacy]').forEach(b=>b.onclick=()=>{photos.splice(Number(b.dataset.removeLegacy),1);preview()})};preview();
    $('legacyCancel').onclick=()=>showDetail(r.id);
    $('legacyForm').onsubmit=async e=>{e.preventDefault();const button=e.target.querySelector('[type=submit]');button.disabled=true;try{const files=[...$('legacyPhotos').files];if(photos.length+files.length>3)throw Error('Choose up to three photos total.');const added=[];for(const file of files)added.push(await readRecipePhoto(file));await commitEdit(r,{legacy:{from:$('legacyFrom').value.trim(),story:$('legacyStory').value.trim(),photos:[...photos,...added]}});showDetail(r.id)}catch(err){toast(err.message);button.disabled=false}};
  }

  let discovered=[];
  $('discoverForm').onsubmit=async e=>{
    e.preventDefault();
    const today=new Date().toLocaleDateString('en-CA');
    const ingredients=pantry().filter(x=>!x.expiry||x.expiry>=today).map(x=>x.name);
    if(!ingredients.length)return toast('Add ingredients to My Kitchen first.');
    if(ingredients.length>80)return toast('Discovery supports up to 80 ingredients.');
    if(!confirm('Send your available ingredient names and recipe preferences to Google Gemini to generate recipes?'))return;
    const button=$('discoverBtn');button.disabled=true;button.textContent='Discovering…';$('discoverStatus').textContent='Creating recipes for your kitchen…';$('discoverResults').replaceChildren();discovered=[];
    const account=user?.id||'guest';
    try{
      const response=await fetch('/api/discover-recipes',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({ingredients,missing:Number($('discoverMissing').value),minutes:Number($('discoverMinutes').value),servings:Number($('discoverServings').value)})});
      const data=await response.json();if(!response.ok)throw Error(data.error||'Discovery failed.');
      if(account!==(user?.id||'guest'))return;
      discovered=data.recipes||[];
      $('discoverStatus').textContent=discovered.length?'AI-generated suggestions. Check quantities, ingredients and cooking safety before using.':'No recipes met your preferences. Try allowing missing ingredients or more time.';
      $('discoverResults').innerHTML=discovered.map((r,i)=>'<article class="panel"><div class="eyebrow">AI-GENERATED RECIPE</div><h2>'+escapeHtml(r.title)+'</h2><p>'+escapeHtml(r.description)+'</p><p class="muted small">'+escapeHtml(r.totalTime)+' · '+escapeHtml(r.servings)+' servings</p><p>'+escapeHtml(r.missing.length?'Additional ingredients: '+r.missing.join(', '):'All listed ingredient names available — check quantities.')+'</p><details><summary>Preview ingredients and instructions</summary><ul>'+r.ingredients.map(x=>'<li>'+escapeHtml(x)+'</li>').join('')+'</ul><ol>'+r.instructions.map(x=>'<li>'+escapeHtml(x)+'</li>').join('')+'</ol></details><button class="btn primary" style="margin-top:12px" data-save-discovered="'+i+'">Save to My Recipes</button></article>').join('');
    }catch(err){$('discoverStatus').textContent=err.message}
    finally{button.disabled=false;button.textContent='Discover Recipes'}
  };
  $('discoverResults').onclick=e=>{const b=e.target.closest('[data-save-discovered]');if(!b)return;const r=discovered[Number(b.dataset.saveDiscovered)];if(!r)return;saveRecipe(r);b.disabled=true;b.textContent='Saved'};

  $('kitchenForm').onsubmit=e=>{e.preventDefault();const name=$('kitchenName').value.trim();if(!name)return;const items=pantry();if(items.some(x=>x.name.toLowerCase()===name.toLowerCase()))return toast('Already in your kitchen.');if(savePantry([...items,{id:uid(),name,category:$('kitchenCategory').value,expiry:$('kitchenExpiry').value}]))e.target.reset()};
  $('kitchenItems').onclick=e=>{const b=e.target.closest('[data-pantry-remove]');if(b)savePantry(pantry().filter(x=>x.id!==b.dataset.pantryRemove))};
  $('legacyAdd').onclick=()=>{const r=recipes.find(x=>x.id===$('legacySelect').value);if(r)editLegacy(r);else toast('Choose a saved recipe first.')};

  const servingChoices = new Map();
  const fractionMap = {'½':.5,'⅓':1/3,'⅔':2/3,'¼':.25,'¾':.75,'⅛':.125,'⅜':.375,'⅝':.625,'⅞':.875};
  function parseAmount(t) {
    t=String(t).trim();
    if (fractionMap[t]!==undefined) return fractionMap[t];
    let m=t.match(/^(\d+)\s+(\d+)\/(\d+)$/);
    if(m) return +m[1]+(+m[2]/+m[3]);
    m=t.match(/^(\d+)([½⅓⅔¼¾⅛⅜⅝⅞])$/);
    if(m) return +m[1]+fractionMap[m[2]];
    m=t.match(/^(\d+)\/(\d+)$/);
    if(m) return +m[1]/+m[2];
    return /^\d+(\.\d+)?$/.test(t) ? +t : null;
  }
  function formatAmount(n) {
    const whole=Math.floor(n+0.00001), rem=n-whole;
    const fractions=[[.125,'⅛'],[.25,'¼'],[1/3,'⅓'],[.375,'⅜'],[.5,'½'],[.625,'⅝'],[2/3,'⅔'],[.75,'¾'],[.875,'⅞']];
    if(rem<.015) return String(whole);
    const match=fractions.find(f=>Math.abs(f[0]-rem)<.015);
    if(match) return (whole?whole+' ':'')+match[1];
    return String(+n.toFixed(2));
  }
  function scaleIngredient(value,factor) {
    const text=String(value);
    if(factor===1) return text;
    const number='(?:\\d+\\s+\\d+\\/\\d+|\\d+[½⅓⅔¼¾⅛⅜⅝⅞]|\\d+\\/\\d+|\\d+(?:\\.\\d+)?|[½⅓⅔¼¾⅛⅜⅝⅞])';
    const re=new RegExp('^(\\s*)(about\\s+|approx(?:imately)?\\.?\\s+)?('+number+')(\\s*(?:-|–|to)\\s*('+number+'))?','i');
    const m=text.match(re);
    if(!m) return text;
    const first=parseAmount(m[3]), second=m[5]?parseAmount(m[5]):null;
    if(first===null || (m[5] && second===null)) return text;
    return m[1]+(m[2]||'')+formatAmount(first*factor)+(m[5]?'–'+formatAmount(second*factor):'')+text.slice(m[0].length);
  }
  function baseServingCount(value) {
    const m=String(value||'').match(/\d+(?:\.\d+)?/);
    return m && +m[0]>0 ? +m[0] : null;
  }

  // Readable time labels for ISO 8601 durations imported from recipe sites.
  function formatDuration(value) {
    const raw = String(value || '').trim();
    if (!raw) return '—';
    const match = raw.match(/^P(?:([0-9]+)D)?(?:T(?:([0-9]+)H)?(?:([0-9]+)M)?(?:([0-9]+)S)?)?$/i);
    if (!match || !match.slice(1).some(Boolean)) return raw;
    const parts = [];
    if (match[1] && Number(match[1])) parts.push(Number(match[1]) + ' d');
    if (match[2] && Number(match[2])) parts.push(Number(match[2]) + ' hr');
    if (match[3] && Number(match[3])) parts.push(Number(match[3]) + ' min');
    if (match[4] && Number(match[4])) parts.push(Number(match[4]) + ' sec');
    return parts.join(' ') || '0 min';
  }


  function shareRecipe(r){
    const recipe={title:r.title,description:r.description||'',prepTime:r.prepTime||'',cookTime:r.cookTime||'',totalTime:r.totalTime||'',servings:r.servings||'',ingredients:(r.ingredients||[]).map(x=>x.name||x),instructions:r.instructions||[],aiGenerated:r.aiGenerated===true};
    if(/^https?:\/\//i.test(r.sourceUrl||''))recipe.sourceUrl=r.sourceUrl;
    const text=[recipe.title,recipe.servings?'Servings: '+recipe.servings:'',recipe.totalTime?'Time: '+recipe.totalTime:'','','Ingredients',...recipe.ingredients.map(x=>'• '+x),'','Instructions',...recipe.instructions.map((x,i)=>(i+1)+'. '+x)].join('\n');
    const encoded=encodeURIComponent(JSON.stringify(recipe));
    const url=encoded.length<=30000?location.origin+'/#sharedRecipe='+encoded:'';
    const dialog=document.createElement('dialog');dialog.className='photo-dialog';dialog.setAttribute('aria-label','Share recipe');
    dialog.innerHTML='<div class="photo-dialog-inner"><h2>Share recipe</h2><p>Send a copy of '+escapeHtml(r.title)+'. Private family stories, photos and checked ingredients are not included.</p><button class="btn primary" id="nativeRecipeShare">Share recipe</button><button class="btn ghost" id="copyRecipeLink" '+(!url?'disabled':'')+'>Copy recipe link</button><button class="btn ghost" id="copyRecipeText">Copy recipe text</button><p class="muted small" role="status" id="shareRecipeStatus">'+(!url?'This recipe is too long for a share link. Share or copy the text instead.':'Anyone with the link can read and import this recipe.')+'</p><button class="btn ghost" id="closeRecipeShare">Cancel</button></div>';
    document.body.append(dialog);dialog.addEventListener('close',()=>dialog.remove(),{once:true});dialog.showModal();
    const copy=async value=>{try{await navigator.clipboard.writeText(value);$('shareRecipeStatus').textContent='Copied! Ready to send.'}catch{const field=document.createElement('textarea');field.className='field';field.value=value;field.readOnly=true;dialog.querySelector('.photo-dialog-inner').append(field);field.focus();field.select();$('shareRecipeStatus').textContent='Select and copy the text manually.'}};
    $('copyRecipeLink').onclick=()=>copy(url);$('copyRecipeText').onclick=()=>copy(text);
    $('nativeRecipeShare').onclick=async()=>{if(!navigator.share)return copy(url||text);try{await navigator.share(url?{title:recipe.title,text:'A recipe from Mama’s Cookbook: '+recipe.title,url}:{title:recipe.title,text});dialog.close()}catch(e){if(e.name!=='AbortError')$('shareRecipeStatus').textContent='Sharing unavailable. Use a copy option instead.'}};
    $('closeRecipeShare').onclick=()=>dialog.close();
  }

  function showDetail(id) {
    currentId = id; const r = recipes.find(x => x.id === id); if (!r) return;
    setPage('detail');
    const baseServings=baseServingCount(r.servings);
    const chosenServings=baseServings ? (servingChoices.get(id) || baseServings) : null;
    const multiplier=baseServings ? chosenServings/baseServings : 1;
    const checked = (r.ingredients || []).filter(x => x.checked).length, total = (r.ingredients || []).length;
    $('detail').innerHTML = `<div class="recipe-detail-top"><div><div class="eyebrow">${r.aiGenerated?"AI-GENERATED RECIPE":"FROM YOUR COOKBOOK"}</div><h1>${escapeHtml(r.title)}</h1></div></div><div class="recipe-actions" role="group" aria-label="Recipe actions"><button type="button" class="recipe-action favorite ${r.favorite ? 'is-saved' : ''}" id="favoriteBtn" aria-pressed="${!!r.favorite}" aria-label="${r.favorite ? 'Remove from favorites' : 'Add to favorites'}"><svg viewBox="0 0 24 24" aria-hidden="true"><path d="M20.8 4.6a5.5 5.5 0 0 0-7.8 0L12 5.7l-1.1-1.1a5.5 5.5 0 0 0-7.8 7.8L12 21l8.8-8.6a5.5 5.5 0 0 0 0-7.8z"/></svg>${r.favorite ? 'Saved' : 'Favorite'}</button><button type="button" class="recipe-action" id="editBtn"><svg viewBox="0 0 24 24" aria-hidden="true"><path d="M12 20h9M16.5 3.5a2.1 2.1 0 0 1 3 3L9 17l-4 1 1-4z"/></svg>Edit</button><button type="button" class="recipe-action" id="shareBtn"><svg viewBox="0 0 24 24" aria-hidden="true"><path d="M12 16V3m-5 5 5-5 5 5M5 12v8h14v-8"/></svg>Share</button><button type="button" class="recipe-action danger" id="deleteBtn"><svg viewBox="0 0 24 24" aria-hidden="true"><path d="M4 7h16M10 11v6M14 11v6M6 7l1 14h10l1-14M9 7V4h6v3"/></svg>Delete</button></div></div>
      <div class="recipe-photo-area"><button type="button" class="photo-target ${validPhoto(r.image)?'has-photo':'no-photo'}" id="addPhotoBtn" aria-label="${validPhoto(r.image)?'Change Photo':'Add Photo'}">${validPhoto(r.image)?`<img class="detail-photo" src="${escapeHtml(r.image)}" alt="${escapeHtml(r.title)}">`:'' }<span class="photo-overlay" id="photoOverlay">${validPhoto(r.image)?"Change Photo":"Add Photo"}</span></button><input type="file" id="recipePhotoInput" accept="image/*" hidden></div><dialog class="photo-dialog" id="photoDialog" aria-labelledby="photoDialogTitle"><div class="photo-dialog-inner"><div class="photo-grip" aria-hidden="true"></div><div class="photo-dialog-icon" aria-hidden="true">＋</div><h2 id="photoDialogTitle">${validPhoto(r.image)?"Change Photo":"Add Photo"}</h2><p>Choose a picture for your recipe.</p><button type="button" class="btn primary" id="chooseRecipePhoto">Choose photo</button><button type="button" class="btn ghost" id="cancelRecipePhoto">Cancel</button></div></dialog>
      <div class="stats"><div class="stat"><small>Prep time</small><b>${escapeHtml(formatDuration(r.prepTime))}</b></div><div class="stat"><small>Cook time</small><b>${escapeHtml(formatDuration(r.cookTime))}</b></div><div class="stat"><small>Servings</small>${baseServings ? `<div class="serving-controls"><button type="button" id="servingMinus" aria-label="Decrease servings" ${chosenServings<=1?'disabled':''}>−</button><b>${chosenServings}</b><button type="button" id="servingPlus" aria-label="Increase servings" ${chosenServings>=100?'disabled':''}>+</button></div>` : `<b>${escapeHtml(r.servings || '—')}</b>`}</div></div>
      <div class="recipe-columns">      <div class="panel recipe-ingredients"><div class="ingredient-heading"><h2>Ingredients</h2><span class="pill" id="ingredientCount">${checked}/${total} checked</span></div><div class="progress"><span id="ingredientProgress" style="width:${total ? checked/total*100 : 0}%"></span></div><p class="muted small">Check off each ingredient as you gather or add it.</p><div id="ingredients">${(r.ingredients||[]).map((item,i)=>`<label class="ingredient ${item.checked?'checked':''}"><input type="checkbox" data-ingredient="${i}" ${item.checked?'checked':''}><span>${escapeHtml(scaleIngredient(item.name || item,multiplier))}</span></label>`).join('') || '<p class="muted small">No ingredients added.</p>'}</div><button type="button" class="btn ghost shopping-add-recipe" id="addShoppingRecipe">＋ Add to shopping list</button><button class="btn ghost" id="resetIngredients" style="margin-top:12px;font-size:11px;padding:8px 11px">Reset checkboxes</button></div>
      <div class="panel recipe-instructions"><h2>Instructions</h2>${(r.instructions||[]).map((step,i)=>`<div class="step"><div class="stepnum">${i+1}</div><div>${escapeHtml(step)}</div></div>`).join('') || '<p class="muted small">No instructions added.</p>'}</div>
</div>
      ${r.sourceUrl ? `<p class="muted small">Original recipe: <a href="${escapeHtml(r.sourceUrl)}" target="_blank" rel="noopener noreferrer">View website ↗</a></p>` : ''}`;
    $('detail').insertAdjacentHTML('beforeend', '<div class="panel"><h2>Family Legacy</h2>'+(r.legacy?'<p class="muted">'+escapeHtml(r.legacy.from||'Family recipe')+'</p><p class="legacy-story">'+escapeHtml(r.legacy.story||'')+'</p>'+(r.legacy.photos||[]).filter(validPhoto).map(p=>'<a href="'+escapeHtml(p)+'" download="recipe-card.jpg"><img class="legacy-card-image" src="'+escapeHtml(p)+'" alt="Original recipe card"></a>').join(''):'')+'<button class="btn ghost" id="legacyEdit">'+(r.legacy?'Edit family story':'Preserve as family recipe')+'</button></div>');
    $('legacyEdit').onclick=()=>editLegacy(r);
    if (baseServings) {
      $('servingMinus').onclick=()=>{ if(chosenServings>1){servingChoices.set(id,chosenServings-1);showDetail(id);} };
      $('servingPlus').onclick=()=>{ if(chosenServings<100){servingChoices.set(id,chosenServings+1);showDetail(id);} };
    }
    $('addShoppingRecipe').onclick=()=>addShopping((r.ingredients||[]).map(x=>scaleIngredient(x.name||x,multiplier)),r.title);
    $('shareBtn').onclick=()=>shareRecipe(r);
    $('editBtn').onclick=()=>editRecipe(r);
    if(longInstructions(r.instructions)){if(!formattingRecipes.has(r))queueMicrotask(()=>formatInstructions(r));const b=document.createElement('button');b.type='button';b.className='btn ghost';b.textContent='✦ Simplify long steps';b.style.margin='12px 0';b.onclick=async()=>{b.disabled=true;b.textContent='Formatting…';await formatInstructions(r,true);b.disabled=false;b.textContent='✦ Simplify long steps'};$('detail').prepend(b);}
    const photoDialog=$('photoDialog');
    $('addPhotoBtn').onclick=()=>{if(!photoDialog.open)photoDialog.showModal();};
    $('cancelRecipePhoto').onclick=()=>photoDialog.close();
    photoDialog.addEventListener('click',e=>{if(e.target===photoDialog)photoDialog.close();});
    $('chooseRecipePhoto').onclick=()=>{photoDialog.close();$('recipePhotoInput').click();};
    $('recipePhotoInput').onchange=async e=>{
      const file=e.target.files[0];if(!file)return;
      const button=$('addPhotoBtn');button.disabled=true;$('photoOverlay').textContent='Saving photo…';
      try {const image=await readRecipePhoto(file);await commitEdit(r,{image});if(currentId===id&&page==='detail')showDetail(id);}
      catch(error){toast(error.message);button.disabled=false;$('photoOverlay').textContent=validPhoto(r.image)?'Change Photo':'Add Photo';}
    };
    $('favoriteBtn').onclick = () => { r.favorite = !r.favorite; persist(); showDetail(id); };
    $('deleteBtn').onclick = async () => {
      if (!confirm('Permanently delete this recipe? This cannot be undone.')) return;
      const button = $('deleteBtn');
      button.disabled = true;
      button.textContent = 'Deleting…';
      rememberDeleted(id);
      recipes = recipes.filter(x => x.id !== id);
      localStorage.setItem(localKey, JSON.stringify(recipes));
      currentId = null;
      setPage('recipes');
      if (user && supabase) {
        try {
          const {error} = await supabase.from('recipes').delete().eq('id', id).eq('user_id', user.id);
          if (error) throw error;
          forgetDeleted(id);
          toast('Recipe permanently deleted.');
        } catch (error) {
          console.warn('Cloud deletion will retry:', error);
          toast('Removed here. Cloud deletion will retry when you sync.');
        }
      } else {
        toast('Recipe permanently deleted.');
      }
    };
    function updateProgress() { const n = r.ingredients.filter(x => x.checked).length; $('ingredientCount').textContent = `${n}/${r.ingredients.length} checked`; $('ingredientProgress').style.width = `${r.ingredients.length ? n/r.ingredients.length*100 : 0}%`; }
    $('ingredients').querySelectorAll('[data-ingredient]').forEach(input => input.addEventListener('change', () => { r.ingredients[Number(input.dataset.ingredient)].checked = input.checked; input.closest('label').classList.toggle('checked', input.checked); updateProgress(); persist(); }));
    $('resetIngredients').onclick = () => { r.ingredients.forEach(x => x.checked = false); persist(); showDetail(id); };
  }

  const longInstructions=steps=>steps.some(x=>typeof x==='string'&&x.length>420);
  function splitLongSteps(steps){
    return steps.flatMap(step=>{
      if(typeof step!=='string'||step.length<=420)return [step];
      const parts=step.split(/(?<=[.!?])\s+(?=[A-Z])|(?<=[.!?])(?=[A-Z][a-z])/).filter(Boolean);
      if(parts.length<2)return [step];
      const result=[];let chunk='';
      for(const part of parts){
        if(chunk&&chunk.length+1+part.length>220){result.push(chunk);chunk=''}
        chunk+=(chunk?' ':'')+part;
      }
      if(chunk)result.push(chunk);
      return result;
    });
  }
  const formattingRecipes=new WeakSet();
  async function formatInstructions(r,interactive=false){
    const original=r.instructions.slice(), account=user?.id||'guest';
    if(!longInstructions(original)||formattingRecipes.has(r))return;
    formattingRecipes.add(r);
    const normalize=x=>x.join('').replace(/\s/g,'');
    try{
      let steps=splitLongSteps(original);
      if(longInstructions(steps)){
        try{
          const response=await fetch('/api/format-steps',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({steps})});
          const data=await response.json();
          if(response.ok&&Array.isArray(data.steps)&&data.steps.every(x=>typeof x==='string')&&data.steps.length>steps.length&&normalize(data.steps)===normalize(original))steps=data.steps;
        }catch(e){console.warn('AI step formatting unavailable',e)}
      }
      if(account!==(user?.id||'guest')||!recipes.includes(r)||JSON.stringify(r.instructions)!==JSON.stringify(original))return;
      if(steps.length<=original.length||normalize(steps)!==normalize(original)){if(interactive)toast('No suitable split found. Original instructions retained.');return}
      await commitEdit(r,{instructions:steps});
      if(page==='detail'&&currentId===r.id&&!$('editRecipeForm')&&!$('legacyForm'))showDetail(r.id);
    }catch(e){if(interactive)toast(e.message)}
    finally{formattingRecipes.delete(r)}
  }

  function saveRecipe(recipe) {
    const r = { id: uid(), title: decodeEntities(recipe.title || 'Untitled recipe'), description: decodeEntities(recipe.description || ''), prepTime: recipe.prepTime || '', cookTime: recipe.cookTime || '', totalTime: recipe.totalTime || '', servings: recipe.servings || '', image: recipe.image || '', ingredients: (recipe.ingredients || []).map(x => ({name: decodeEntities(typeof x === 'string' ? x : x.name), checked: false})), instructions: (recipe.instructions || []).map(decodeEntities), sourceUrl: recipe.sourceUrl || '', favorite: false, aiGenerated: recipe.aiGenerated === true, createdAt: new Date().toISOString() };
    recipes.unshift(r); currentId = r.id; persist(); setPage('recipes'); toast('Saved to My Recipes!');
    if(longInstructions(r.instructions))formatInstructions(r);
  }
  $('addMain').onclick = $('emptyAdd').onclick = () => setPage('import');
  $('accountBtn').onclick = () => { $('authModal').classList.remove('hidden'); $('authStatus').textContent = supabase ? (user ? `Signed in as ${user.email}` : 'Sign in or create an account to enable cloud sync.') : 'Cloud sync needs Supabase project settings. See the setup guide.'; };
  document.querySelectorAll('[data-page]').forEach(b => b.addEventListener('click', () => setPage(b.dataset.page)));
  $('brandHome')?.addEventListener('click', event => { if (event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return; event.preventDefault(); setPage('recipes'); });
  document.querySelectorAll('[data-back]').forEach(b => b.addEventListener('click', () => setPage('recipes')));
  $('detailBack').onclick = () => setPage('recipes');
  $('search').addEventListener('input', render);
  document.addEventListener('click', e => { const cardEl = e.target.closest('[data-open]'); if (cardEl) showDetail(cardEl.dataset.open); });
  $('importForm').addEventListener('submit', async e => {
    e.preventDefault(); const url = $('recipeUrl').value.trim(); const button = $('importBtn'); button.disabled = true; button.textContent = 'Importing…'; $('importStatus').textContent = 'Fetching the recipe page and extracting its ingredients and steps…';
    try {
      const response = await fetch('/api/import', {method:'POST', headers:{'Content-Type':'application/json'}, body:JSON.stringify({url})});
      const data = await response.json(); if (!response.ok) { const error = new Error(data.error || 'Recipe import failed.'); error.code = data.code; throw error; }
      saveRecipe(data.recipe); $('recipeUrl').value = '';
    } catch (error) {
      $('importStatus').textContent = error.message;
      if (error.code === 'SOURCE_BLOCKED') {
        $('importStatus').textContent += ' Use the Paste recipe text section below; your recipe URL will be kept as its source.';
        $('pasteText').focus({preventScroll:true});
        $('pasteText').scrollIntoView({behavior:'smooth',block:'center'});
        toast('Website blocked automatic import. Paste the recipe text instead.');
      } else {
        toast('Could not import that page. Try pasting the recipe text.');
      }
    }
    finally { button.disabled = false; button.textContent = 'Import recipe →'; }
  });
  function parsePasted(text) {
    const lines = text.split(/\r?\n/).map(x => x.trim()).filter(Boolean);
    const ingredientStart = lines.findIndex(x => /ingredients/i.test(x));
    const instructionStart = lines.findIndex((x,i) => i > Math.max(ingredientStart, -1) && /instructions|directions|method|preparation/i.test(x));
    const ingredients = ingredientStart >= 0 ? lines.slice(ingredientStart+1, instructionStart > ingredientStart ? instructionStart : undefined).map(x => x.replace(/^[-•*\s]+/, '')).filter(Boolean) : [];
    const instructions = instructionStart >= 0 ? lines.slice(instructionStart+1).map(x => x.replace(/^\d+[.)]\s*/, '')).filter(x => x.length > 3) : [];
    if (!ingredients.length || !instructions.length) throw new Error('Could not identify both the ingredients and instructions. Try adding the recipe manually.');
    return {title: lines[0].replace(/^#+\s*/, '').slice(0,100) || 'Pasted recipe', ingredients, instructions};
  }
  let photoVariants=[];
  function fillPhotoVariant(){
    const r=photoVariants[Number($('photoVariant').value)];
    if(!r)return;
    $('photoTitle').value=r.title;
    $('photoTime').value=r.totalTime;
    $('photoIngredients').value=r.ingredients.join('\n');
    $('photoSteps').value=r.instructions.join('\n');
  }
  document.addEventListener('cookbook-photo-review',e=>{
    photoVariants=e.detail.variants;
    $('photoVariant').replaceChildren(...photoVariants.map((r,i)=>new Option(r.servings||'Recipe '+(i+1),String(i))));
    $('photoWarnings').textContent=(e.detail.warnings||[]).join(' ')||'Check quantities and instructions against the original card before saving.';
    fillPhotoVariant(); $('photoReview').classList.remove('hidden'); $('photoReview').scrollIntoView({behavior:'smooth',block:'start'});
  });
  $('photoVariant').onchange=fillPhotoVariant;
  $('photoCancel').onclick=()=>{$('photoReview').classList.add('hidden');photoVariants=[];};
  $('photoSave').onclick=()=>{
    const r=photoVariants[Number($('photoVariant').value)];if(!r)return;
    const title=$('photoTitle').value.trim(), ingredients=$('photoIngredients').value.split(/\r?\n/).map(x=>x.trim()).filter(Boolean), instructions=$('photoSteps').value.split(/\r?\n/).map(x=>x.trim()).filter(Boolean);
    if(!title||!ingredients.length||!instructions.length)return toast('Complete the recipe before saving.');
    saveRecipe({...r,title,totalTime:$('photoTime').value.trim(),ingredients,instructions});
    $('photoReview').classList.add('hidden');photoVariants=[];$('recipeFiles').value='';
  };
  $('usePaste').onclick = () => { try { const r = parsePasted($('pasteText').value); r.sourceUrl = $('recipeUrl').value.trim(); saveRecipe(r); $('pasteText').value=''; } catch(e) { toast(e.message); } };
  $('manualForm').addEventListener('submit', e => { e.preventDefault(); const ingredients = $('manualIngredients').value.split(/\r?\n/).map(x=>x.trim()).filter(Boolean); const instructions = $('manualSteps').value.split(/\r?\n/).map(x=>x.trim()).filter(Boolean); if (!ingredients.length || !instructions.length) return toast('Add ingredients and instructions first.'); saveRecipe({title:$('manualTitle').value.trim(),prepTime:$('manualPrep').value,cookTime:$('manualCook').value,ingredients,instructions}); $('manualForm').reset(); });
  $('googleSignIn').onclick = async () => {
    if (!supabase) return $('authStatus').textContent = 'Cloud sync needs Supabase configuration.';
    $('authStatus').textContent = 'Opening Google sign-in…';
    const {error} = await supabase.auth.signInWithOAuth({
      provider: 'google',
      options: { redirectTo: window.location.origin + window.location.pathname }
    });
    if (error) $('authStatus').textContent = error.message;
  };
  $('signOut').onclick = async () => {
    if (!supabase) return;
    const {error} = await supabase.auth.signOut();
    if (error) return $('authStatus').textContent = error.message;
    user = null; syncEnabled = false; recipes = []; localStorage.removeItem(localKey);
    updateAccountUI(); render();
    $('authStatus').textContent = 'Signed out.';
    $('authModal').classList.add('hidden');
  };
  $('signIn').onclick = async () => { if (!supabase) return $('authStatus').textContent = 'Cloud sync has not been configured yet.'; const {error} = await supabase.auth.signInWithPassword({email:$('authEmail').value,password:$('authPassword').value}); $('authStatus').textContent = error?.message || 'Signed in. Syncing…'; };
  $('signUp').onclick = async () => { if (!supabase) return $('authStatus').textContent = 'Cloud sync has not been configured yet.'; const {error} = await supabase.auth.signUp({email:$('authEmail').value,password:$('authPassword').value}); $('authStatus').textContent = error?.message || 'Check your email to confirm your account.'; };
  function closeAuthModal() { $('authModal').classList.add('hidden'); }
  $('authClose').onclick = closeAuthModal;
  $('authX').onclick = closeAuthModal;
  $('authModal').addEventListener('click', event => {
    if (event.target === $('authModal')) closeAuthModal();
  });
  document.addEventListener('keydown', event => {
    if (event.key === 'Escape' && !$('authModal').classList.contains('hidden')) closeAuthModal();
  });
  // Browser bookmarklet extracts public Recipe JSON-LD from the page the user is viewing.
  const bookmarklet = "javascript:(function(){try{var found=null;function walk(x){if(!x||typeof x!=='object')return;if(Array.isArray(x)){x.forEach(walk);return}var t=x['@type'];if((Array.isArray(t)?t:[t]).includes('Recipe')&&!found)found=x;Object.keys(x).forEach(function(k){if(k==='@graph'||k==='mainEntity')walk(x[k])})}document.querySelectorAll('script[type=\"application/ld+json\"]').forEach(function(s){try{walk(JSON.parse(s.textContent))}catch(e){}});if(!found){alert('No recipe card data found on this page. Try a different recipe page.');return}function txt(v){return Array.isArray(v)?v.map(txt).join(', '):v&&typeof v==='object'?(v.text||v.name||''):String(v||'')}var steps=[];function add(v){if(Array.isArray(v)){v.forEach(add);return}if(v&&typeof v==='object'){if(v.itemListElement){add(v.itemListElement);return}if(v.text||v.name)steps.push(txt(v.text||v.name));return}if(v)steps.push(txt(v))}add(found.recipeInstructions);var recipe={title:txt(found.name),description:txt(found.description),ingredients:(found.recipeIngredient||[]).map(txt),instructions:steps,servings:txt(found.recipeYield),prepTime:txt(found.prepTime),cookTime:txt(found.cookTime),totalTime:txt(found.totalTime),image:typeof found.image==='string'?found.image:Array.isArray(found.image)?txt(found.image[0]):found.image&&found.image.url||'',sourceUrl:location.href};if(!recipe.ingredients.length||!recipe.instructions.length){alert('Recipe card is incomplete. Try another page.');return}var url='https://recipe-keeper-9uls.onrender.com/#sharedRecipe='+encodeURIComponent(JSON.stringify(recipe));if(url.length>30000){alert('Recipe is too large for one-click sharing.');return}window.open(url,'_blank')}catch(e){alert('Could not read recipe: '+e.message)}})();";
  // Android/Chromium Web Share Target: a shared URL is passed to this app as a query parameter.
  const params = new URLSearchParams(location.search); const shared = params.get('url') || params.get('text');
  if (params.get('shared') === '1' || shared) { const candidate = shared && shared.match(/https?:\/\/\S+/)?.[0]; if (candidate) { $('recipeUrl').value = candidate; setPage('import'); history.replaceState({}, '', '/'); } }
  const sharedRecipeHash = location.hash.startsWith('#sharedRecipe=') ? location.hash.slice('#sharedRecipe='.length) : null;
  if (sharedRecipeHash) {
    history.replaceState({}, '', location.pathname);
    try {
      if (sharedRecipeHash.length > 30000) throw new Error('Shared recipe is too large.');
      const imported = JSON.parse(decodeURIComponent(sharedRecipeHash));
      if (!imported || !Array.isArray(imported.ingredients) || !Array.isArray(imported.instructions) || !imported.ingredients.length || !imported.instructions.length) throw new Error('Shared recipe is incomplete.');
      const clean=x=>typeof x==='string'?x.slice(0,3000):'';
      const safe={title:clean(imported.title),description:clean(imported.description),prepTime:clean(imported.prepTime),cookTime:clean(imported.cookTime),totalTime:clean(imported.totalTime),servings:clean(imported.servings),ingredients:imported.ingredients.slice(0,100).map(clean).filter(Boolean),instructions:imported.instructions.slice(0,100).map(clean).filter(Boolean),sourceUrl:/^https?:\/\//i.test(imported.sourceUrl||'')?clean(imported.sourceUrl):'',aiGenerated:imported.aiGenerated===true};
      if(!safe.ingredients.length||!safe.instructions.length)throw Error('Shared recipe is incomplete.');
      if (confirm('Save "' + String(safe.title || 'Shared recipe').slice(0, 100) + '" to My Recipes?')) saveRecipe(safe);
    } catch (error) { toast('Could not read shared recipe: ' + error.message); setPage('import'); }
  }
  if ('serviceWorker' in navigator && location.protocol.startsWith('http')) navigator.serviceWorker.register('/sw.js').catch(console.warn);
  updateAccountUI(); render();
})();
