import React from 'react';
import { Link } from 'react-router-dom';
import { Tag, MapPin, ChevronDown, SlidersHorizontal, Ship, Anchor, Heart, Plus } from 'lucide-react';

interface ExploreFiltersPanelProps {
  categories: string[];
  cities: string[];
  category: string;
  city: string;
  onCategoryChange: (value: string) => void;
  onCityChange: (value: string) => void;
  onOpenFilters: () => void;
  activeMarineFilterCount?: number;
  className?: string;
}

/** Shared exploration panel for the homepage and listing details. */
export default function ExploreFiltersPanel({
  categories, cities, category, city, onCategoryChange, onCityChange,
  onOpenFilters, activeMarineFilterCount = 0, className = 'flex',
}: ExploreFiltersPanelProps) {
  return (
    <aside
      aria-label="Explore ConnectBoat"
      className={`min-w-0 flex-col gap-2 rounded-3xl border border-slate-700 bg-slate-950 p-3.5 shadow-xl ${className}`}
    >
      <label className="relative flex h-11 lg:h-10 w-full items-center gap-2 rounded-xl border border-slate-600 bg-slate-800/80 px-3 text-white transition-colors hover:bg-slate-800">
        <Tag size={17} className="shrink-0 text-sky-200" />
        <span className="sr-only">All Categories</span>
        <select
          value={category}
          onChange={(e) => onCategoryChange(e.target.value)}
          className="w-full min-w-0 appearance-none bg-transparent pr-5 text-sm font-semibold text-white outline-none"
        >
          <option value="Todas" className="bg-slate-900">All Categories</option>
          <option value="__cheap_boats__" className="bg-slate-900">Cheap &amp; Free Boats UK</option>
          {categories.map((c, i) => (
            <option key={i} value={c} className="bg-slate-900">{c}</option>
          ))}
        </select>
        <ChevronDown size={16} className="pointer-events-none absolute right-3 shrink-0 text-slate-300" />
      </label>

      <label className="relative flex h-11 lg:h-10 w-full items-center gap-2 rounded-xl border border-slate-600 bg-slate-800/80 px-3 text-white transition-colors hover:bg-slate-800">
        <MapPin size={17} className="shrink-0 text-sky-200" />
        <span className="sr-only">All Locations</span>
        <select
          value={city}
          onChange={(e) => onCityChange(e.target.value)}
          translate="no"
          className="notranslate w-full min-w-0 appearance-none bg-transparent pr-5 text-sm font-semibold text-white outline-none"
        >
          <option value="Todas" className="bg-slate-900">All Locations</option>
          {cities.map((c, i) => (
            <option key={i} value={c} className="bg-slate-900">{c}</option>
          ))}
        </select>
        <ChevronDown size={16} className="pointer-events-none absolute right-3 shrink-0 text-slate-300" />
      </label>

      <button
        type="button"
        onClick={onOpenFilters}
        className="flex h-11 lg:h-10 w-full items-center gap-2 rounded-xl border border-slate-600 bg-slate-800/80 px-3 text-left text-sm font-semibold text-white transition-colors hover:bg-slate-800"
      >
        <SlidersHorizontal size={17} className="shrink-0 text-sky-200" />
        <span className="flex-1">Filters</span>
        {activeMarineFilterCount > 0 && (
          <span className="rounded-full bg-sky-400 px-1.5 py-0.5 text-[10px] font-black text-slate-950">
            {activeMarineFilterCount}
          </span>
        )}
      </button>

      <button
        type="button"
        onClick={() => onCategoryChange('Boats for Sale')}
        className="flex h-11 lg:h-10 w-full items-center gap-2 rounded-xl border border-slate-600 bg-slate-800/80 px-3 text-left text-sm font-semibold text-white transition-colors hover:border-sky-400 hover:bg-slate-800"
      >
        <Ship size={17} className="shrink-0 text-sky-200" />
        <span>Boats for Sale</span>
      </button>

      <Link
        to="/boats-for-hire"
        className="flex h-11 lg:h-10 w-full items-center gap-2 rounded-xl border border-slate-600 bg-slate-800/80 px-3 text-sm font-semibold text-white transition-colors hover:border-sky-400 hover:bg-slate-800"
      >
        <Anchor size={17} className="shrink-0 text-sky-200" />
        <span>Boats for Hire</span>
      </Link>

      <Link
        to="/profile?tab=favorites"
        className="flex h-11 lg:h-10 w-full items-center gap-2 rounded-xl border border-slate-600 bg-slate-800/80 px-3 text-sm font-semibold text-white transition-colors hover:border-sky-400 hover:bg-slate-800"
      >
        <Heart size={17} className="shrink-0 text-sky-200" />
        <span>Favourites</span>
      </Link>

      <Link
        to="/create-ad"
        className="mt-auto flex min-h-[72px] w-full items-center justify-center gap-2 rounded-2xl border border-cyan-200/60 bg-gradient-to-r from-sky-500 via-blue-500 to-cyan-400 px-3 text-center text-sm xl:text-base font-black leading-tight text-white shadow-[0_0_24px_rgba(14,165,233,0.42)] transition-all hover:-translate-y-0.5 hover:from-sky-400 hover:via-blue-400 hover:to-cyan-300 hover:shadow-[0_0_30px_rgba(34,211,238,0.55)] focus-visible:outline-none focus-visible:ring-4 focus-visible:ring-sky-300/50"
      >
        <Plus size={28} strokeWidth={2.8} className="shrink-0" />
        <span>START YOUR<br />FREE LISTING</span>
      </Link>
      <p className="text-center text-[10px] font-bold leading-tight text-slate-200">
        Add photos <span className="text-amber-300">•</span> Enter details <span className="text-amber-300">•</span> Publish
      </p>
    </aside>
  );
}
