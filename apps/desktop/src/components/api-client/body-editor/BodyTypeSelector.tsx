import React from 'react';
import type { RequestBodyType } from '@ownshell/core';
import { cn, Select } from '@ownshell/ui';
import { useTranslation } from 'react-i18next';

import { BODY_TYPES } from './body-types';

interface BodyTypeSelectorProps {
  value: RequestBodyType;
  onChange: (type: RequestBodyType) => void;
}

export const BodyTypeSelector: React.FC<BodyTypeSelectorProps> = ({ value, onChange }) => {
  const { t } = useTranslation();

  return (
    <div className="@container shrink-0 border-b border-border bg-secondary/30">
      <div className="py-1.5 px-3 @[710px]:hidden">
        <Select
          aria-label={t('api.bodyFormat')}
          className="h-8 py-1! text-xs!"
          value={value}
          options={BODY_TYPES.map((type) => ({
            value: type.value,
            label: t('api.body.types.' + type.value),
          }))}
          onChange={(event) => {
            const type = BODY_TYPES.find((item) => item.value === event.target.value);
            if (type) onChange(type.value);
          }}
        />
      </div>
      <div className="hidden @[710px]:flex items-center gap-1 px-3 py-1.5">
        {BODY_TYPES.map((type) => (
          <button
            key={type.value}
            type="button"
            onClick={() => onChange(type.value)}
            className={cn(
              'px-2 py-1.5 text-xs font-medium rounded-md transition-colors',
              value === type.value
                ? 'bg-primary text-primary-foreground'
                : 'text-muted-foreground hover:text-foreground hover:bg-accent'
            )}
          >
            {t(`api.body.types.${type.value}`, type.label)}
          </button>
        ))}
      </div>
    </div>
  );
};
