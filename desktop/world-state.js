'use strict';
(function (root) {
  const { emptyAudio, validateAudio, LIMITS: AUDIO_LIMITS } = typeof module !== 'undefined' ? require('./world-audio.js') : root.PolycraftWorldAudio;
  const { emptyEffects, validateEffects, LIMITS: EFFECT_LIMITS } = typeof module !== 'undefined' ? require('./world-effects.js') : root.PolycraftWorldEffects;
  const VERSION = 18;
  const WORKER_CUES = Object.freeze({ lumber: 'welcomeLumber', stone: 'welcomeStone', building: 'welcomeBuilding', defences: 'welcomeDefences' });
  const MUSIC = new Set(['aud_music_theme', 'aud_music_day', 'aud_music_night', 'aud_music_battle', 'aud_music_battle_boss']);
  const BATTLE_NOTICES = Object.freeze({ idPlayStateBattleStarted: 'newsflashBattleStarted', idPlayStateBattleEnded: 'newsflashBattleEnded', idPlayStateBattleBegun: 'newsflashBattleCountdown' });
  function captureBattleNotices(game) {
    const messages = game.getGuiManager?.().gameMessages || {};
    return Object.entries(BATTLE_NOTICES).flatMap(([id, style]) => {
      const message = messages[id], remaining = message?.endTime - game.globals.appCurrentTime;
      return message?.guiArchetype === style && remaining > 0 ? [{ id, text1: message.text1, text2: message.text2, remaining: Math.min(id === 'idPlayStateBattleBegun' ? 0.1 : 3, remaining) }] : [];
    });
  }
  const LIMITS = Object.freeze({ spaces: 128, blocks: 20000, entities: 10000 });
  const entityFields = ['archetype', 'interactive', 'resourceReady', 'attackCursor', 'workerCue', 'location', 'scale', 'rotation', 'mesh', 'health'];
  const meshFields = ['path', 'transform', 'visible', 'skin'];
  const object = value => value !== null && typeof value === 'object' && !Array.isArray(value);
  const number = value => typeof value === 'number' && Number.isFinite(value) && Math.abs(value) <= 1e9;
  const vector = (value, size) => Array.isArray(value) && value.length === size && Array.from(value).every(number);
  const name = value => typeof value === 'string' && value.length > 0 && value.length <= 256;
  function requireValue(valid, message) { if (!valid) throw new Error('Invalid world snapshot: ' + message); }
  function keys(value, expected) {
    return object(value) && Object.keys(value).length === expected.length && expected.every(key => Object.hasOwn(value, key));
  }
  function validateHeader(value) {
    requireValue(Number.isSafeInteger(value.tick) && value.tick >= 0 && number(value.time) && value.time >= 0, 'invalid simulation time.');
    requireValue(number(value.dayTime) && value.dayTime >= 0 && value.dayTime <= 24 && name(value.hero), 'invalid island clock or hero.');
    requireValue(value.music === null || MUSIC.has(value.music), 'invalid island music.');
    requireValue(Array.isArray(value.notices) && value.notices.length <= 3, 'invalid battle notices.');
    const notices = new Set();
    for (const notice of value.notices) {
      requireValue(keys(notice, ['id', 'text1', 'text2', 'remaining']) && typeof notice.id === 'string' && Object.hasOwn(BATTLE_NOTICES, notice.id) && !notices.has(notice.id) && [notice.text1, notice.text2].every(text => typeof text === 'string' && text.length <= 256) && number(notice.remaining) && notice.remaining > 0 && notice.remaining <= (notice.id === 'idPlayStateBattleBegun' ? 0.1 : 3), 'invalid battle notice.');
      notices.add(notice.id);
    }
    validateAudio(value.audio, value.time);
    validateEffects(value.effects, value.time);
    requireValue(value.torch === null || (keys(value.torch, ['transform', 'visible']) && vector(value.torch.transform, 12) && typeof value.torch.visible === 'boolean'), 'invalid hero light.');
    requireValue(value.combat === null || keys(value.combat, ['target', 'inDamageRange']) && name(value.combat.target) && typeof value.combat.inDamageRange === 'boolean', 'invalid combat target.');
    const camera = value.camera;
    requireValue(keys(camera, ['mode', 'dead', 'buildingAge', 'destination', 'pathDestination', 'lookAhead', 'timeHeld', 'heroes', 'enemies', 'center']) && ['explore', 'war', 'building', 'dead'].includes(camera.mode) && typeof camera.dead === 'boolean' && number(camera.buildingAge) && camera.buildingAge >= 0 && number(camera.timeHeld) && camera.timeHeld >= 0 && vector(camera.center, 3), 'invalid camera context.');
    requireValue(camera.destination === null && camera.lookAhead === null || vector(camera.destination, 3) && vector(camera.lookAhead, 3), 'invalid camera movement.');
    requireValue(camera.pathDestination === null || vector(camera.pathDestination, 3), 'invalid path destination.');
    for (const list of [camera.heroes, camera.enemies]) requireValue(Array.isArray(list) && list.length <= LIMITS.entities && Array.from(list).every(name) && new Set(list).size === list.length, 'invalid camera actors.');
  }
  function validateBlock(block, assets) {
    requireValue(keys(block, ['archetype', 'location', 'scale', 'rotation']) && name(block.archetype) && vector(block.location, 3) && vector(block.scale, 3) && number(block.rotation), 'invalid terrain block.');
    if (assets) requireValue(assets.hasBlock(block.archetype), 'unknown terrain block.');
  }
  function validateEntity(entity, assets, partial = false) {
    requireValue(object(entity) && Object.hasOwn(entity, 'id') && name(entity.id) && (partial ? Object.keys(entity).length > 1 && Object.keys(entity).every(key => key === 'id' || entityFields.includes(key)) : keys(entity, ['id', ...entityFields])), 'invalid entity.');
    const has = key => !partial || Object.hasOwn(entity, key);
    if (has('archetype')) requireValue(entity.archetype === null || name(entity.archetype), 'invalid entity archetype.');
    if (has('interactive')) requireValue(typeof entity.interactive === 'boolean', 'invalid interaction flag.');
    if (has('resourceReady')) requireValue(typeof entity.resourceReady === 'boolean', 'invalid resource readiness.');
    if (has('attackCursor')) requireValue(typeof entity.attackCursor === 'boolean', 'invalid target cursor.');
    if (has('workerCue')) requireValue(entity.workerCue === null || entity.workerCue === 'sleeping' || typeof entity.workerCue === 'string' && Object.hasOwn(WORKER_CUES, entity.workerCue), 'invalid worker cue.');
    for (const key of ['location', 'scale']) if (has(key)) requireValue(vector(entity[key], 3), 'invalid entity vector.');
    if (has('rotation')) requireValue(number(entity.rotation), 'invalid entity rotation.');
    if (has('mesh') && entity.mesh !== null) {
      const mesh = entity.mesh;
      requireValue(object(mesh) && (partial ? Object.keys(mesh).length > 0 && Object.keys(mesh).every(key => meshFields.includes(key)) : keys(mesh, meshFields)), 'invalid entity mesh.');
      if (!partial || Object.hasOwn(mesh, 'path')) {
        requireValue(typeof mesh.path === 'string' && mesh.path.length > 0 && mesh.path.length <= 512 && !mesh.path.includes('..') && !/[:\\\x00-\x1f]/.test(mesh.path) && !mesh.path.startsWith('/'), 'invalid entity mesh.');
        if (assets) requireValue(assets.hasMesh(mesh.path), 'unknown mesh asset.');
      }
      if (!partial || Object.hasOwn(mesh, 'transform')) requireValue(vector(mesh.transform, 12), 'invalid mesh transform.');
      if (!partial || Object.hasOwn(mesh, 'visible')) requireValue(typeof mesh.visible === 'boolean', 'invalid mesh visibility.');
      if (!partial || Object.hasOwn(mesh, 'skin')) requireValue(mesh.skin === null || (Array.isArray(mesh.skin) && mesh.skin.length > 0 && mesh.skin.length <= 3072 && mesh.skin.length % 12 === 0 && Array.from(mesh.skin).every(number)), 'invalid skin matrices.');
    }
    if (has('health') && entity.health !== null) {
      const health = entity.health;
      requireValue(keys(health, ['current', 'maximum', 'bar', 'damage']) && number(health.current) && number(health.maximum) && health.maximum >= 0, 'invalid entity health.');
      requireValue(health.bar === null || keys(health.bar, ['row', 'scale', 'level']) && number(health.bar.row) && Math.abs(health.bar.row) <= 1000 && number(health.bar.scale) && health.bar.scale >= 0 && health.bar.scale <= 1000 && Number.isInteger(health.bar.level) && health.bar.level >= 1 && health.bar.level <= 64, 'invalid health bar.');
      requireValue(health.damage === null || keys(health.damage, ['changedAt', 'onlyOffscreen']) && number(health.damage.changedAt) && typeof health.damage.onlyOffscreen === 'boolean', 'invalid damage indicator.');
    }
  }
  function validateSnapshot(snapshot, assets) {
    requireValue(keys(snapshot, ['version', 'tick', 'time', 'dayTime', 'hero', 'music', 'notices', 'audio', 'effects', 'torch', 'camera', 'combat', 'spaces']), 'missing or unexpected fields.');
    requireValue(snapshot.version === VERSION, 'incompatible version.');
    validateHeader(snapshot);
    requireValue(Array.isArray(snapshot.spaces) && snapshot.spaces.length > 0 && snapshot.spaces.length <= LIMITS.spaces, 'invalid space count.');
    const ids = new Set();
    let blocks = 0, entities = 0;
    for (const space of snapshot.spaces) {
      requireValue(keys(space, ['extents', 'transform', 'blocks', 'entities']) && vector(space.extents, 6) && vector(space.transform, 12), 'invalid space transform.');
      requireValue(space.extents.slice(0, 3).every((low, index) => low <= space.extents[index + 3]), 'inverted space bounds.');
      requireValue(Array.isArray(space.blocks) && Array.isArray(space.entities), 'invalid space contents.');
      blocks += space.blocks.length; entities += space.entities.length;
      requireValue(blocks <= LIMITS.blocks && entities <= LIMITS.entities, 'too many world objects.');
      for (const block of space.blocks) validateBlock(block, assets);
      for (const entity of space.entities) {
        validateEntity(entity, assets);
        requireValue(!ids.has(entity.id), 'duplicate entity identity.'); ids.add(entity.id);
      }
    }
    requireValue(ids.has(snapshot.hero), 'the selected hero is missing.');
    requireValue(snapshot.camera.heroes.includes(snapshot.hero) && [...snapshot.camera.heroes, ...snapshot.camera.enemies].every(id => ids.has(id)), 'unknown camera actor.');
    requireValue(snapshot.combat === null || snapshot.combat.target !== snapshot.hero && ids.has(snapshot.combat.target), 'unknown combat target.');
    return snapshot;
  }
  function captureSnapshot(game, hero = game.getHero()) {
    const torch = game.gameLighting?.getHeroLightState(hero);
    const snapshot = {
      version: VERSION,
      tick: game.gameClock.getFrameIndex(),
      time: game.globals.gameCurrentTime,
      dayTime: game.getGameDayTime(),
      hero: hero.name,
      music: game.musicString || null,
      notices: captureBattleNotices(game),
      audio: game.desktopAudio?.capture() || emptyAudio(),
      effects: game.desktopEffects?.capture() || emptyEffects(),
      torch: torch ? { transform: Array.from(torch.transform), visible: torch.visible } : null,
      spaces: game.getGameSpaceList().map(space => ({
        extents: Array.from(space.calculateExtents()), transform: Array.from(space.getM43FullTransform()),
        blocks: space.getBlockList().map(block => ({
          archetype: block.getArchetypeName(), location: Array.from(block.getv3Location()),
          scale: Array.from(block.getV3Scale()), rotation: block.getRotationY()
        })),
        // Save files omit heroes and other transient entities; replication must include them.
        entities: space.getEntityList().filter(entity => !entity.shouldBeDestroyed()).map(entity => {
          const mesh = entity.getEC('ECMesh'), health = entity.getEC('ECHealth'), selectable = entity.getEC('ECSelectable'), target = entity.getEC('ECTarget'), worker = entity.getEC('ECWildlingAgent'), resource = entity.getEC('ECResourceDispenser');
          // Native getValid/isSelectable also include host-local UI and proximity, which must not gate guests.
          const skin = mesh?.node?.skinController;
          skin?.update();
          return {
            id: entity.name, archetype: entity.archetypeName || null,
            interactive: selectable?.permanentValid !== false && !!(resource || target || entity.getEC('ECBuilding') || entity.getEC('ECDispenser') || entity.getEC('ECHeroShrine') || entity.getEC('ECCampaignStarter') || worker && hero.isFriendlyWith(entity)),
            resourceReady: !!resource && resource.getResource() > 0,
            attackCursor: !!target && !hero.isFriendlyWith(entity),
            workerCue: worker?.isWaitingForClick() && worker.waitingForClickGUIArchetype && worker.canBeClicked() && Object.entries(WORKER_CUES).find(([, style]) => style === worker.waitingForClickGUIArchetype)?.[0] || (worker?.isSleeping() ? 'sleeping' : null),
            location: Array.from(entity.getv3Location()), scale: Array.from(entity.getV3Scale()), rotation: entity.getRotationY(),
            mesh: mesh?.node ? { path: mesh.getMeshPath(), transform: Array.from(mesh.getm43Transform()), visible: !mesh.node.disabled, skin: skin ? Array.from(skin.output) : null } : null,
            health: health ? { current: health.getHealth(), maximum: health.getMaxHealth(),
              bar: health.shouldDrawBar() ? { row: health.getWorldBarRow(), scale: health.getHealthBarScale(), level: health.archetype.barLevel } : null,
              damage: health.archetype.drawOffScreenIconIfDamagedRecently && health.getTimeSinceHealthChange() < 2.5 ? { changedAt: health.healthChangedTime, onlyOffscreen: health.archetype.onlyDrawIconIfOffScreen } : null } : null
          };
        })
      }))
    };
    const ids = new Set(snapshot.spaces.flatMap(space => space.entities.map(entity => entity.id))), heroes = new Set([hero.name]), enemies = new Set();
    game.applyToHeroEntities(entity => { if (ids.has(entity.name)) heroes.add(entity.name); });
    game.getFactionManager().applyToEnemies(hero, entity => { if (ids.has(entity.name)) enemies.add(entity.name); });
    const builder = hero.getEC('ECPlayerBuilder'), life = hero.getEC('ECPlayerLife'), movement = hero.getEC('ECLocomotion'), destination = movement?.getDestination(), navigation = hero.getEC('ECNav');
    const mode = game.getPlayFlags().cameraMode;
    snapshot.camera = { mode: ['explore', 'war', 'building', 'dead'].includes(mode) ? mode : 'explore', dead: !!life?.isDead(), buildingAge: builder ? Math.max(0, builder.getTimeSinceBuilding()) : 1e9,
      destination: destination ? Array.from(destination) : null, pathDestination: navigation?.isOnPath() ? Array.from(navigation.getv3Destination()) : null, lookAhead: destination ? Array.from(movement.getLookAhead()) : null, timeHeld: movement?.getTimeHeld() || 0, heroes: [...heroes], enemies: [...enemies], center: Array.from(hero.getGameSpace().getv3Location()) };
    const automatic = hero.getEC('ECAutoFire'), target = automatic?.getTargetEntity();
    snapshot.combat = target && target !== hero && !target.shouldBeDestroyed() && ids.has(target.name) ? { target: target.name, inDamageRange: !!automatic.isWithinDamageRange(target.getv3Location()) } : null;
    return validateSnapshot(snapshot);
  }
  // Compare validated wire values in their original key order without encoding them.
  function same(a, b) {
    if (a === b) return true;
    if (a === null || b === null || typeof a !== 'object' || typeof b !== 'object') return false;
    const array = Array.isArray(a);
    if (array !== Array.isArray(b)) return false;
    if (array) {
      if (a.length !== b.length) return false;
      for (let i = 0; i < a.length; i++) if (!same(a[i], b[i])) return false;
      return true;
    }
    const left = Object.keys(a), right = Object.keys(b);
    if (left.length !== right.length) return false;
    for (let i = 0; i < left.length; i++) if (left[i] !== right[i] || !same(a[left[i]], b[right[i]])) return false;
    return true;
  }
  function journalChanges(previous, next) {
    const records = new Map(previous.events.map(event => [event.id, event]));
    return { ...next, events: next.events.filter(event => !same(records.get(event.id), event)) };
  }
  function validateRetention(journal, keep, limit) {
    requireValue(Array.isArray(keep) && keep.length <= limit && Array.from(keep).every((id, index) => Number.isSafeInteger(id) && id > 0 && id <= journal.sequence && (!index || keep[index - 1] < id)), 'invalid journal retention.');
    const retained = new Set(keep);
    requireValue(journal.events.every(event => retained.has(event.id)), 'updated event is not retained.');
  }
  function lostBase() {
    const error = new Error('World update lost synchronization; requesting a fresh snapshot.'); error.code = 'WORLD_BASE_MISMATCH'; return error;
  }
  function restoreJournal(previous, update, keep) {
    const records = new Map([...previous.events, ...update.events].map(event => [event.id, event]));
    return structuredClone({ ...update, events: keep.map(id => { if (!records.has(id)) throw lostBase(); return records.get(id); }) });
  }
  function createDelta(previous, next) {
    validateSnapshot(previous); validateSnapshot(next);
    requireValue(next.tick > previous.tick, 'updates must advance the tick.');
    if (previous.spaces.length !== next.spaces.length) return null;
    const spaces = next.spaces.flatMap((space, index) => {
      const before = previous.spaces[index], patch = { index, remove: [], entities: [] };
      for (const key of ['extents', 'transform', 'blocks']) if (!same(before[key], space[key])) patch[key] = space[key];
      const old = new Map(before.entities.map(entity => [entity.id, entity])), ids = space.entities.map(entity => entity.id);
      const live = new Set(ids);
      patch.remove = before.entities.filter(entity => !live.has(entity.id)).map(entity => entity.id);
      if (!same(before.entities.map(entity => entity.id), ids)) patch.order = ids;
      for (const entity of space.entities) {
        const prior = old.get(entity.id);
        if (!prior) { patch.entities.push(entity); continue; }
        const changed = { id: entity.id };
        for (const key of entityFields) if (!same(prior[key], entity[key])) {
          if (key === 'mesh' && prior.mesh && entity.mesh) {
            const mesh = Object.fromEntries(meshFields.filter(field => !same(prior.mesh[field], entity.mesh[field])).map(field => [field, entity.mesh[field]]));
            if (Object.keys(mesh).length) changed.mesh = mesh;
          }
          else changed[key] = entity[key];
        }
        if (Object.keys(changed).length > 1) patch.entities.push(changed);
      }
      return patch.remove.length || patch.entities.length || Object.keys(patch).length > 3 ? [patch] : [];
    });
    return structuredClone({ version: 2, baseTick: previous.tick, tick: next.tick, time: next.time, dayTime: next.dayTime, hero: next.hero, music: next.music, notices: next.notices, audio: journalChanges(previous.audio, next.audio), audioKeep: next.audio.events.map(event => event.id), effects: journalChanges(previous.effects, next.effects), effectsKeep: next.effects.events.map(event => event.id), torch: next.torch, camera: next.camera, combat: next.combat, spaces });
  }
  function validateDelta(delta, assets) {
    requireValue(keys(delta, ['version', 'baseTick', 'tick', 'time', 'dayTime', 'hero', 'music', 'notices', 'audio', 'audioKeep', 'effects', 'effectsKeep', 'torch', 'camera', 'combat', 'spaces']) && delta.version === 2, 'invalid world update.');
    validateHeader(delta);
    validateRetention(delta.audio, delta.audioKeep, AUDIO_LIMITS.events);
    validateRetention(delta.effects, delta.effectsKeep, EFFECT_LIMITS.events);
    requireValue(Number.isSafeInteger(delta.baseTick) && delta.baseTick >= 0 && delta.tick > delta.baseTick, 'invalid update base.');
    requireValue(Array.isArray(delta.spaces) && delta.spaces.length <= LIMITS.spaces, 'invalid changed spaces.');
    const seen = new Set(); let changes = 0, blocks = 0;
    for (const patch of delta.spaces) {
      requireValue(object(patch) && ['index', 'remove', 'entities'].every(key => Object.hasOwn(patch, key)) && Object.keys(patch).every(key => ['index', 'remove', 'entities', 'extents', 'transform', 'blocks', 'order'].includes(key)), 'invalid space update fields.');
      requireValue(Number.isInteger(patch.index) && patch.index >= 0 && patch.index < LIMITS.spaces && !seen.has(patch.index), 'invalid or repeated space update.'); seen.add(patch.index);
      requireValue(Array.isArray(patch.remove) && Array.isArray(patch.entities) && (changes += patch.remove.length + patch.entities.length) <= 2 * LIMITS.entities, 'too many entity updates.');
      const touched = new Set();
      for (const id of patch.remove) { requireValue(name(id) && !touched.has(id), 'invalid or repeated entity removal.'); touched.add(id); }
      for (const entity of patch.entities) { validateEntity(entity, assets, true); requireValue(!touched.has(entity.id), 'repeated entity update.'); touched.add(entity.id); }
      if (Object.hasOwn(patch, 'order')) requireValue(Array.isArray(patch.order) && patch.order.length <= LIMITS.entities && Array.from(patch.order).every(name) && new Set(patch.order).size === patch.order.length, 'invalid entity ordering.');
      if (Object.hasOwn(patch, 'extents')) requireValue(vector(patch.extents, 6) && patch.extents.slice(0, 3).every((low, index) => low <= patch.extents[index + 3]), 'invalid space bounds.');
      if (Object.hasOwn(patch, 'transform')) requireValue(vector(patch.transform, 12), 'invalid space transform.');
      if (Object.hasOwn(patch, 'blocks')) {
        requireValue(Array.isArray(patch.blocks) && (blocks += patch.blocks.length) <= LIMITS.blocks, 'too many terrain blocks.');
        for (const block of patch.blocks) validateBlock(block, assets);
      }
    }
    return delta;
  }
  function applyDelta(previous, delta, assets) {
    validateDelta(delta, assets);
    requireValue(previous, 'a world snapshot is required before updates.');
    if (delta.baseTick !== previous.tick) throw lostBase();
    const result = structuredClone(previous);
    for (const key of ['tick', 'time', 'dayTime', 'hero', 'music', 'notices', 'torch', 'camera', 'combat']) result[key] = structuredClone(delta[key]);
    result.audio = restoreJournal(previous.audio, delta.audio, delta.audioKeep);
    result.effects = restoreJournal(previous.effects, delta.effects, delta.effectsKeep);
    for (const patch of delta.spaces) {
      requireValue(patch.index < result.spaces.length, 'unknown space update.');
      const space = result.spaces[patch.index], entities = new Map(space.entities.map(entity => [entity.id, entity]));
      for (const id of patch.remove) { requireValue(entities.has(id), 'unknown entity removal.'); entities.delete(id); }
      for (const change of patch.entities) {
        const entity = entities.get(change.id) || { id: change.id };
        for (const key of entityFields) if (Object.hasOwn(change, key)) {
          if (key === 'mesh' && change.mesh !== null) entity.mesh = { ...entity.mesh, ...structuredClone(change.mesh) };
          else entity[key] = structuredClone(change[key]);
        }
        entities.set(change.id, entity);
      }
      if (Object.hasOwn(patch, 'order')) {
        requireValue(patch.order.length === entities.size && patch.order.every(id => entities.has(id)), 'invalid entity ordering.');
        space.entities = patch.order.map(id => entities.get(id));
      } else space.entities = [...entities.values()];
      for (const key of ['extents', 'transform', 'blocks']) if (Object.hasOwn(patch, key)) space[key] = structuredClone(patch[key]);
    }
    return validateSnapshot(result, assets);
  }
  const api = { VERSION, BATTLE_NOTICES, WORKER_CUES, LIMITS, captureSnapshot, validateSnapshot, createDelta, validateDelta, applyDelta };
  if (typeof module !== 'undefined') module.exports = api;
  else root.PolycraftWorldState = api;
})(globalThis);
