-- Marginalia's Progress grid for the Xteink X4 Pro (480 x 800, black on white e-ink).
--
-- Shared by the app (src/app.lua) and the lock screen (src/lock.lua). The firmware loads a
-- lock-screen entry on its own, so bundle.mjs puts a copy of this file in front of each.
--
-- The numbers come from Marginalia's GET /api/progress (worker/src/progress.js): words written
-- per day for the last 400 days, and this year's totals. Counts only, no key needed.
--
-- The layout is the iPhone widget's largest size: the year as January to June over July to
-- December, a column a week, Monday at the top. The page shades a day in four blues; e-ink has
-- black, so a day's words are the size of its square instead (250, 500, 1,000, 2,000 words).
local P = {}

P.SITE = 'https://marginalia.liambwin02.workers.dev'
P.URL = P.SITE .. '/api/progress?tz=auto'     -- auto: the zone of Liam's latest edit
-- the same counts drawn by the Worker in the site's shading and typefaces (worker/src/x4-image.js),
-- 480 x 600; the Lua drawing below is what shows if the picture is missing or will not decode
P.PNG_URL = P.SITE .. '/api/progress.png?tz=auto'
P.PNG_H = 600
P.STEPS = { 250, 500, 1000, 2000 }
P.W, P.H = 480, 800

------------------------------------------------------------------ dates as day numbers

-- days since 1970-01-01 for a calendar date (H. Hinnant's days_from_civil)
function P.day(y, m, d)
  y = y - (m <= 2 and 1 or 0)
  local era = (y >= 0 and y or y - 399) // 400
  local yoe = y - era * 400
  local doy = (153 * (m + (m > 2 and -3 or 9)) + 2) // 5 + d - 1
  local doe = yoe * 365 + yoe // 4 - yoe // 100 + doy
  return era * 146097 + doe - 719468
end

function P.civil(z)
  z = z + 719468
  local era = (z >= 0 and z or z - 146096) // 146097
  local doe = z - era * 146097
  local yoe = (doe - doe // 1460 + doe // 36524 - doe // 146096) // 365
  local doy = doe - (365 * yoe + yoe // 4 - yoe // 100)
  local mp = (5 * doy + 2) // 153
  local d = doy - (153 * mp + 2) // 5 + 1
  local m = mp + (mp < 10 and 3 or -9)
  return yoe + era * 400 + (m <= 2 and 1 or 0), m, d
end

function P.iso(z)
  local y, m, d = P.civil(z)
  return string.format('%04d-%02d-%02d', y, m, d)
end

function P.parse_iso(s)
  local y, m, d = tostring(s or ''):match('^(%d%d%d%d)-(%d%d)-(%d%d)')
  if not y then return nil end
  return P.day(tonumber(y), tonumber(m), tonumber(d))
end

function P.monday(z) return z - (z + 3) % 7 end      -- 1970-01-01 was a Thursday

function P.level(n)
  local l = 0
  for i, step in ipairs(P.STEPS) do if n >= step then l = i end end
  return l
end

-- 186432 -> "186,432"
function P.num(n)
  local s = tostring(math.floor((tonumber(n) or 0) + 0.5))
  local neg = s:sub(1, 1) == '-'
  if neg then s = s:sub(2) end
  s = s:reverse():gsub('(%d%d%d)', '%1,'):reverse()
  if s:sub(1, 1) == ',' then s = s:sub(2) end
  return (neg and '-' or '') .. s
end

local function plural(n, word) return P.num(n) .. ' ' .. word .. (n == 1 and '' or 's') end

------------------------------------------------------------------ the numbers

-- The endpoint's answer (decoded JSON) and the reader's own date -> what the screen shows.
-- clock: { y, m, d } from ctx.clock:now(), or nil when the reader's clock is not set.
function P.model(data, clock)
  if type(data) ~= 'table' then return nil end
  local days = {}
  if type(data.days) == 'table' then
    for k, v in pairs(data.days) do
      local z, n = P.parse_iso(k), tonumber(v)
      if z and n and n > 0 then days[z] = math.floor(n + 0.5) end
    end
  end
  local today = P.parse_iso(data.today) or 0
  -- the reader may be ahead of the last answer (a night without Wi-Fi): its date wins
  if clock and clock.y then
    local mine = P.day(clock.y, clock.m, clock.d)
    if mine > today then today = mine end
  end
  local year = P.civil(today)
  local same = tonumber(data.year) == year            -- last answer was for this year
  local function on(z) return z <= today and days[z] or 0 end
  local week = 0
  for z = P.monday(today), today do week = week + on(z) end
  -- the streak: days in a row with words, up to today (or yesterday, if today has none yet)
  local streak, z = 0, today
  if on(z) == 0 then z = z - 1 end
  while on(z) > 0 do streak = streak + 1; z = z - 1 end
  return {
    days = days, today = today, year = year, on = on, same = same,
    words = same and (tonumber(data.words) or 0) or 0,
    readings = same and (tonumber(data.readings) or 0) or 0,
    essays = same and (tonumber(data.essays) or 0) or 0,
    videos = same and (tonumber(data.videos) or 0) or 0,
    today_words = on(today), week = week, streak = streak,
  }
end

------------------------------------------------------------------ drawing

local function font(name)
  local ok, f = pcall(function() return ctx.fonts[name] end)
  return ok and f or nil
end

local function text(g, x, y, s, name) g:text(x, y, s, { font = font(name) }) end

local CHAR_W = { small = 9, medium = 11, large = 14 }
function P.measure(s, name)
  local f = font(name)
  if f then
    local ok, w = pcall(function() return f:measure(s) end)
    if ok and tonumber(w) then return math.floor(tonumber(w)) end
  end
  return #s * CHAR_W[name]
end

-- large digits drawn as seven-segment bars (the firmware's largest font is 30 px)
local SEG = { ['0'] = 'abcdef', ['1'] = 'bc', ['2'] = 'abged', ['3'] = 'abgcd', ['4'] = 'fgbc', ['5'] = 'afgcd',
              ['6'] = 'afgedc', ['7'] = 'abc', ['8'] = 'abcdefg', ['9'] = 'abcdfg' }
function P.big(g, s, x, y, h)
  local w, t = h // 2, math.max(4, h // 9)
  local half = h // 2
  for ch in s:gmatch('.') do
    local seg = SEG[ch]
    if ch == '1' then
      g:rect(x, y, t, h, { fill = true })                  -- a 1 is one bar wide, not a 0's width
      x = x + t + t // 2 + 2
    elseif seg then
      for sg in seg:gmatch('.') do
        if sg == 'a' then g:rect(x, y, w, t, { fill = true })
        elseif sg == 'b' then g:rect(x + w - t, y, t, half + t // 2, { fill = true })
        elseif sg == 'c' then g:rect(x + w - t, y + half - t // 2, t, h - half + t // 2, { fill = true })
        elseif sg == 'd' then g:rect(x, y + h - t, w, t, { fill = true })
        elseif sg == 'e' then g:rect(x, y + half - t // 2, t, h - half + t // 2, { fill = true })
        elseif sg == 'f' then g:rect(x, y, t, half + t // 2, { fill = true })
        elseif sg == 'g' then g:rect(x, y + half - t // 2, w, t, { fill = true }) end
      end
      x = x + w + t + t // 2 + 2
    elseif ch == ',' then
      g:rect(x, y + h - t, t, t + t // 2, { fill = true })
      x = x + t * 2
    end
  end
  return x
end

-- the grid's geometry: 16 px a week, a 14 px square a day
P.PITCH, P.CELL = 16, 14
local SIZE = { [0] = 2, 6, 9, 12, 14 }            -- a square's side for levels 0..4

-- one square: level 0 a dot, then bigger squares; a ring around today
function P.cell(g, x, y, l, today)
  local s = SIZE[l] or 2
  local o = (P.CELL - s) // 2
  g:rect(x + o, y + o, s, s, { fill = true })
  if today then
    g:rect(x - 2, y - 2, P.CELL + 4, P.CELL + 4)
    g:rect(x - 1, y - 1, P.CELL + 2, P.CELL + 2)
  end
end

local MONTHS = { 'Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec' }

-- n weeks from the Monday `first`, months above; returns the bottom edge
function P.block(g, M, first, n, x, y)
  local last_x = -99
  for c = 0, n - 1 do
    local sy, sm, sd = P.civil(first + c * 7 + 6)          -- the week's Sunday
    local cx = x + c * P.PITCH
    if sd <= 7 and sy == M.year and cx - last_x >= 40 and cx + 28 <= x + n * P.PITCH + 8 then
      text(g, cx, y, MONTHS[sm], 'small')
      last_x = cx
    end
  end
  local top = y + 26
  for c = 0, n - 1 do
    for r = 0, 6 do
      local z = first + c * 7 + r
      local l = z <= M.today and P.level(M.on(z)) or 0
      P.cell(g, x + c * P.PITCH, top + r * P.PITCH, l, z == M.today)
    end
  end
  return top + 7 * P.PITCH
end

-- the whole dashboard, top to `bottom` (the app keeps room for buttons below it)
function P.draw(g, M)
  local W, X0 = P.W, 24
  local jan, jul = P.monday(P.day(M.year, 1, 1)), P.monday(P.day(M.year, 7, 1))
  local n1 = (jul - jan) // 7
  local n2 = (P.monday(P.day(M.year, 12, 31)) - jul) // 7 + 1
  local n = math.max(n1, n2)
  local gx = (W - (n * P.PITCH - (P.PITCH - P.CELL))) // 2

  text(g, X0, 22, 'Words written in ' .. M.year, 'medium')
  P.big(g, P.num(M.words), X0, 56, 60)
  local figs = plural(M.readings, 'reading') .. '    ' .. plural(M.essays, 'essay') .. '    ' .. plural(M.videos, 'video')
  text(g, X0, 132, figs, 'medium')

  local y = P.block(g, M, jan, n, gx, 180)
  y = P.block(g, M, jul, n, gx, y + 18)

  -- the legend: Less, the five sizes, More
  y = y + 20
  text(g, gx, y - 3, 'Less', 'small')
  local lx = gx + P.measure('Less', 'small') + 10
  for l = 0, 4 do P.cell(g, lx + l * 20, y, l, false) end
  lx = lx + 5 * 20 + 6
  text(g, lx, y - 3, 'More', 'small')
  local steps = '250 · 500 · 1k · 2k+ words'
  text(g, W - gx - P.measure(steps, 'small'), y - 3, steps, 'small')

  y = y + 40
  g:line(X0, y, W - X0, y)
  local rows = {
    { 'Today', plural(M.today_words, 'word') },
    { 'This week', plural(M.week, 'word') },
    { 'Streak', plural(M.streak, 'day') },
  }
  for i, row in ipairs(rows) do
    local ry = y + 18 + (i - 1) * 44
    text(g, X0, ry, row[1], 'large')
    text(g, W - X0 - P.measure(row[2], 'large'), ry, row[2], 'large')
  end
  return y + 18 + #rows * 44
end

-- the saved picture, decoded, or nil (then the caller draws with P.draw)
function P.image()
  local bytes = P.read('progress.png')
  if not bytes then return nil end
  local ok, img = pcall(function() return ctx.image:decode(bytes) end)
  if ok and img and tonumber(img.width) == P.W then return img end
  return nil
end

-- the grid screen from the top edge y: the Worker's picture when there is one, else drawn here.
-- M (the counts) still decides the year: a picture from last year is not shown on New Year's Day.
function P.screen(g, M, y, img)
  if img and M.same then
    local ok = pcall(function() g:image(img, 0, y) end)
    if ok then return y + P.PNG_H end
  end
  return P.draw(g, M)
end

-- "Updated 14:05", "Updated yesterday 22:10", "Updated 3 days ago", by the reader's clock
function P.stamp(fetched, now)
  if not (fetched and now and now.epoch and now.local_sec) then return '' end
  local off = now.local_sec - now.epoch                   -- the reader's zone, in seconds
  local at, nowl = fetched + off, now.epoch + off
  local days = nowl // 86400 - at // 86400
  local hm = string.format('%02d:%02d', at % 86400 // 3600, at % 3600 // 60)
  if days <= 0 then return 'Updated ' .. hm end
  if days == 1 then return 'Updated yesterday ' .. hm end
  return 'Updated ' .. days .. ' days ago'
end

-- the reader's clock: { y, m, d, epoch, local_sec } or nil
function P.clock()
  local ok, t = pcall(function() return ctx.clock:now() end)
  if not ok or type(t) ~= 'table' then return nil end
  local c = { epoch = tonumber(t.epoch_sec), local_sec = tonumber(t.local_sec) }
  if t.valid ~= false and tonumber(t.year) and tonumber(t.year) >= 2024 then
    c.y, c.m, c.d = math.floor(tonumber(t.year)), math.floor(tonumber(t.month)), math.floor(tonumber(t.day))
  end
  if c.epoch then c.epoch = math.floor(c.epoch) end
  if c.local_sec then c.local_sec = math.floor(c.local_sec) end
  return c
end

------------------------------------------------------------------ the saved answer

function P.read(name)
  local ok, s = pcall(function() return ctx.storage:read(name) end)
  return (ok and type(s) == 'string') and s or nil
end

function P.write(name, s) pcall(function() ctx.storage:write(name, s) end) end

-- the last good answer and when it came (epoch seconds), or nil
function P.load()
  local body = P.read('progress.json')
  if not body then return nil end
  local ok, data = pcall(function() return ctx.json:decode(body) end)
  if not ok or type(data) ~= 'table' then return nil end
  return data, tonumber(P.read('fetched.txt'))
end

-- The Worker's pictures: the screen, and one for each Desk widget size (sideloaded build only).
P.PICTURES = { { url = P.PNG_URL, file = 'progress.png' } }
-- store: cut
for _, size in ipairs({ '1x1', '2x1', '2x2' }) do
  P.PICTURES[#P.PICTURES + 1] = { url = P.PNG_URL .. '&view=' .. size, file = 'w' .. size:gsub('x', '') .. '.png' }
end
-- store: end

function P.fetch_pictures(i, finish)
  local pic = P.PICTURES[i]
  if not pic then finish(); return end
  local ok, job = pcall(function()
    return ctx.net:request({ url = pic.url, method = 'GET', timeout_ms = 30000 }, function(c, r)
      pcall(function()
        local code = type(r) == 'table' and (tonumber(r.status) or tonumber(r.code)) or nil
        if type(r) == 'table' and type(r.body) == 'string' and (not code or code < 400) and r.body:sub(2, 4) == 'PNG' then
          P.write(pic.file, r.body)
        end
      end)
      P.fetch_pictures(i + 1, finish)
    end)
  end)
  if not (ok and job ~= nil) then finish() end
end

-- ask Marginalia; done(data or nil, error text or nil). Returns false if it could not ask.
function P.fetch(done)
  local ok, job = pcall(function()
    return ctx.net:request({ url = P.URL, method = 'GET', timeout_ms = 30000 }, function(c, resp)
      local okh, err = pcall(function()
        if type(resp) ~= 'table' or type(resp.body) ~= 'string' then done(nil, 'no answer'); return end
        local code = tonumber(resp.status) or tonumber(resp.code)
        if code and code >= 400 then done(nil, 'Marginalia answered ' .. code); return end
        local okj, data = pcall(function() return ctx.json:decode(resp.body) end)
        if not okj or type(data) ~= 'table' or type(data.days) ~= 'table' then done(nil, 'not the counts'); return end
        P.write('progress.json', resp.body)
        local now = P.clock()
        if now and now.epoch then P.write('fetched.txt', tostring(now.epoch)) end
        -- then the pictures, one after another; the counts are good whether or not they come
        P.fetch_pictures(1, function() done(data, nil) end)
      end)
      if not okh then done(nil, tostring(err)) end
    end)
  end)
  return ok and job ~= nil
end

-- The Desk widget (Dynamic Desk, API 2.25), in the three sizes the firmware offers: 1x1 today,
-- 2x1 (the wide one) this week day by day, 2x2 the year. The system draws it from the layout
-- files (writing_*.json) and this snapshot of text fields; it is refreshed whenever the app or the
-- lock screen runs, and marked stale at the reader's next midnight.
local DAY_NAMES = { 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat', 'Sun' }

-- a day's words in a narrow column: 940, 1.2k, 12k
function P.short(n)
  if n <= 0 then return '·' end
  if n >= 10000 then return (n // 1000) .. 'k' end
  if n >= 1000 then return (n // 1000) .. '.' .. (n % 1000 // 100) .. 'k' end
  return tostring(n)
end

-- The widgets' grid. A widget is drawn by the system from text fields, so the grid is set in
-- type: a shade character a day, Monday on the top row, a column a week, as on the page.
-- A widget's text has one colour, black, and no greys (the reader draws widgets itself, from
-- text fields), so a day is a solid square or an empty one: filled from 250 words, the page's
-- first shade. One glyph pair of the same width, so the columns line up.
P.SHADES = { [0] = '□', '■', '■', '■', '■' }
P.WIDGET_WEEKS = { ['1x1'] = 9, ['2x1'] = 19, ['2x2'] = 19 }   -- the grid spans the widget

function P.glyph_rows(M, weeks)
  local first = P.monday(M.today) - (weeks - 1) * 7
  local rows = {}
  for r = 0, 6 do
    local cells = {}
    for c = 0, weeks - 1 do
      local z = first + c * 7 + r
      local ch = z <= M.today and P.SHADES[P.level(M.on(z))] or P.SHADES[0]
      cells[#cells + 1] = ch
    end
    rows[r + 1] = table.concat(cells, ' ')
  end
  return rows
end

function P.widget_fields(M, updated)
  local f = {
    year = 'Writing in ' .. M.year,
    words = plural(M.words, 'word'),
    today = plural(M.today_words, 'word'),
    today_tag = 'written today',
    week = P.num(M.week) .. ' words this week',
    week_short = P.num(M.week) .. ' this week',
    streak = plural(M.streak, 'day') .. ' in a row',
    yearline = P.num(M.words) .. ' in ' .. M.year .. (M.streak > 1 and (' · ' .. M.streak .. '-day streak') or ''),
    figs = plural(M.readings, 'reading') .. ' · ' .. plural(M.essays, 'essay') .. ' · ' .. plural(M.videos, 'video'),
    today_line = plural(M.today_words, 'word') .. ' today',
    updated = updated or '',
  }
  for size, weeks in pairs(P.WIDGET_WEEKS) do
    for r, row in ipairs(P.glyph_rows(M, weeks)) do f['g' .. size:gsub('x', '') .. '_' .. r] = row end
  end
  f.streak_big = M.streak == 1 and '1-day streak' or (P.num(M.streak) .. '-day streak')
  f.legend = P.SHADES[0] .. ' under 250 words   ' .. P.SHADES[1] .. ' 250 or more'
  local mon = P.monday(M.today)
  for i = 1, 7 do
    local z = mon + i - 1
    f['d' .. i] = DAY_NAMES[i] .. (z == M.today and '•' or '')
    f['w' .. i] = z <= M.today and P.short(M.on(z)) or ''
  end
  return f
end

function P.publish_widget(M, updated)
  -- store: cut (Xteink's store API has no widgets yet; export.py drops this block)
  if not M then return end
  if not ctx.widget then return nil, 'this firmware has no desk widgets' end
  -- Each size is one picture the Worker drew (?view=1x1|2x1|2x2): the site's fonts and grey
  -- squares, which widget text cannot have. An image node shows it, as other apps' widgets show
  -- their icons. If a picture is missing or will not decode, the size's one text line says the
  -- essentials instead.
  local images, missing = {}, false
  for _, size in ipairs({ '1x1', '2x1', '2x2' }) do
    local key = 'w' .. size:gsub('x', '')
    local bytes = P.read(key .. '.png')
    local ok, img = pcall(function() return bytes and ctx.image:decode(bytes) end)
    if ok and img then images[key] = img else missing = true end
  end
  local f = P.widget_fields(M, updated)
  local snap = { images = images, open = { page = 'main' },
                 note = missing and (f.week .. ' · ' .. f.streak_big) or '' }
  local now = P.clock()
  if now and now.epoch and now.local_sec then
    snap.expires_at = now.epoch - (now.local_sec % 86400) + 86400   -- "today" is stale after midnight
  end
  local ok, res, err = pcall(function() return ctx.widget:publish('writing', snap) end)
  local pictures = true
  if not ok or res == false or res == nil and err then
    -- refused with pictures: publish the text alone, so the widget still says something
    snap.images, snap.note, pictures = nil, f.week .. ' · ' .. f.streak_big, false
    ok, res, err = pcall(function() return ctx.widget:publish('writing', snap) end)
  end
  if not ok or res == false or res == nil and err then
    return nil, tostring(ok and err or res):sub(1, 40)
  end
  -- The reader has no widget picker: the phone app's Dynamic Desk editor places it. Say which
  -- sizes this desk takes, as a sign that the reader has the widget.
  local got, sizes = pcall(function() return ctx.widget:sizes() end)
  local list = {}
  if got and type(sizes) == 'table' then
    for _, key in ipairs({ '1x1', '2x1', '2x2' }) do if sizes[key] then list[#list + 1] = key end end
  end
  return true, (#list > 0 and table.concat(list, ' ') or 'saved') .. (pictures and '' or ', text only')
  -- store: end
end

return P
