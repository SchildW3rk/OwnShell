<script setup lang="ts">
import { computed } from 'vue';
import { useData, withBase, type DefaultTheme } from 'vitepress';

const { theme, frontmatter: page, lang } = useData<DefaultTheme.Config>();
const chapters = computed(() =>
  theme.value.nav
    ?.filter((item): item is DefaultTheme.NavItemWithChildren => 'items' in item)
    .map(({ text, items }) => ({ text, items: items.filter((entry) => 'link' in entry) }))
);
const guides = {
  install: '/getting-started',
  ssh: '/features/ssh#hosts',
  query: '/features/databases#query-builder',
};

function search() {
  document.querySelector<HTMLButtonElement>('#local-search button')?.click();
}
</script>

<template>
  <main class="manual">
    <header>
      <div class="frame intro">
        <h1>{{ page.heading }}<span aria-hidden="true">_</span></h1>
        <svg
          class="book"
          viewBox="0 0 400 240"
          fill="none"
          stroke="currentColor"
          stroke-linejoin="round"
          aria-hidden="true"
        >
          <defs>
            <path
              id="spread"
              d="M105 34 Q181 22 239 77 Q307 29 374 34 L296 161 Q229 156 161 204 Q103 149 27 161 Z"
            />
            <linearGradient id="paper">
              <stop stop-color="currentColor" stop-opacity=".04" />
              <stop offset=".48" stop-color="currentColor" stop-opacity=".2" />
              <stop offset=".6" stop-color="currentColor" stop-opacity=".04" />
              <stop offset="1" stop-color="currentColor" stop-opacity=".1" />
            </linearGradient>
          </defs>
          <g fill="var(--vp-c-bg)">
            <path
              d="M98 51 Q172 39 239 94 Q305 46 384 51 L306 186 Q239 179 172 226 Q162 236 150 226 Q93 174 12 186 Z"
            />
            <use v-for="y in [18, 12, 6, 0]" :key="y" href="#spread" :y="y" />
          </g>
          <use href="#spread" fill="url(#paper)" />
          <path d="M239 77 161 204" />
          <path
            v-for="y in 9"
            :key="y"
            d="M247 91 Q290 62 341 57"
            :transform="'translate(' + -6 * y + ' ' + 10 * y + ')'"
          />
          <path
            d="M118 74 134 99 97 108 M133 116 163 129"
            stroke-width="8"
            stroke-linejoin="miter"
          />
        </svg>
        <button class="find" type="button" @click="search">
          <span class="vpi-search" aria-hidden="true"></span>
          {{ page.search }}
          <kbd aria-hidden="true">/</kbd>
        </button>
      </div>
    </header>
    <div class="frame">
      <section>
        <h2>{{ page.start }}</h2>
        <ol class="start">
          <li v-for="(path, key) in guides" :key="key">
            <a :href="withBase((lang === 'de' ? '/de' : '') + path)"
              >{{ page[key] }}<span class="vpi-arrow-right" aria-hidden="true"
            /></a>
          </li>
        </ol>
      </section>
      <div class="directory">
        <section v-for="chapter in chapters" :key="chapter.text">
          <h2>{{ chapter.text }}</h2>
          <ul>
            <li v-for="entry in chapter.items" :key="entry.link">
              <a :href="withBase(entry.link)">
                {{ entry.text }}
                <span
                  :class="
                    entry.link.startsWith('https:')
                      ? 'vpi-arrow-right external'
                      : 'vpi-chevron-right'
                  "
                  aria-hidden="true"
                />
              </a>
            </li>
          </ul>
        </section>
      </div>
    </div>
  </main>
</template>

<style scoped>
.frame {
  width: min(1120px, 88%);
  margin-inline: auto;
}
header {
  background-image:
    linear-gradient(90deg, var(--grid) 1px, transparent 1px),
    linear-gradient(var(--grid) 1px, transparent 1px);
  background-size: 40px 40px;
  background-position: center;
  border-bottom: 1px solid var(--vp-c-divider);
}
.intro {
  display: grid;
  grid-template-columns: 3fr 2fr;
  align-items: center;
  gap: 24px;
  padding-block: 36px;
}
h1 {
  font-size: clamp(42px, 6vw, 78px);
  letter-spacing: -0.06em;
  font-weight: 800;
  line-height: 1.15;
  align-self: end;
}
h1 span,
.book {
  color: var(--flare);
}
.book {
  stroke-width: 1.5;
  width: min(100%, 360px);
  grid-area: 1 / 2 / 3;
  justify-self: center;
  filter: drop-shadow(0 6px 20px rgb(255 89 41 / 12%));
}
.find {
  display: flex;
  align-items: center;
  align-self: start;
  gap: 12px;
  padding: 0 16px;
  height: 52px;
  max-width: 500px;
  border: 1px solid var(--vp-c-border);
  border-radius: 7px;
  color: var(--vp-c-text-2);
  background: var(--vp-c-bg-alt);
  font-weight: 500;
}
.find:hover {
  border-color: var(--vp-c-brand-1);
}
kbd {
  margin-left: auto;
  font: 14px/24px var(--vp-font-family-mono);
  border: 1px solid var(--vp-c-border);
  border-radius: 4px;
  width: 24px;
}
section {
  margin-top: 40px;
}
h2 {
  margin-bottom: 10px;
  font-size: 22px;
  letter-spacing: -0.03em;
  font-weight: 750;
}
.start,
.directory,
ul {
  display: grid;
  column-gap: 40px;
}
.start {
  counter-reset: step;
  grid-template-columns: repeat(3, 1fr);
}
.directory {
  grid-template-columns: repeat(3, 1fr);
}
.directory section:first-child {
  grid-column: span 2;
}
section:first-child ul {
  grid-template-columns: repeat(2, 1fr);
}
li {
  border-bottom: 1px solid var(--vp-c-divider);
}
a {
  display: flex;
  align-items: center;
  gap: 12px;
  min-height: 50px;
  padding: 10px 0;
  font-weight: 550;
  font-size: 15px;
}
.start a {
  font-weight: 650;
  font-size: 16px;
  min-height: 60px;
}
.start a::before {
  counter-increment: step;
  content: counter(step, decimal-leading-zero);
  font: 14px var(--vp-font-family-mono);
  color: var(--vp-c-brand-1);
}
a span {
  flex: none;
  margin-left: auto;
  color: var(--vp-c-text-2);
}
.external {
  transform: rotate(-45deg);
}
a:hover,
a:hover span {
  color: var(--vp-c-brand-1);
}
@media (max-width: 1040px) {
  .start,
  .directory {
    grid-template-columns: 1fr;
  }
  .directory section:first-child {
    grid-column: auto;
  }
  .start a {
    min-height: 50px;
  }
}
@media (max-width: 639px) {
  .intro {
    grid-template-columns: auto 1fr;
    gap: 18px 8px;
    padding-block: 24px;
  }
  h1 {
    align-self: center;
    font-size: clamp(30px, 9.5vw, 46px);
  }
  .book {
    width: min(100%, 128px);
    grid-row: 1;
    justify-self: end;
    stroke-width: 2.5;
  }
  .find {
    grid-column: 1 / -1;
    height: 48px;
  }
  kbd {
    display: none;
  }
  section {
    margin-top: 28px;
  }
  section:first-child ul {
    grid-template-columns: 1fr;
  }
  h2 {
    font-size: 20px;
    margin-bottom: 4px;
  }
  .start a {
    font-size: 15px;
  }
}
</style>
