'use client';

import Link from 'next/link';
import { useState } from 'react';
import { Search } from 'lucide-react';

import { Button } from '@/components/ui/button';
import { Field, FieldGroup, FieldLabel } from '@/components/ui/field';
import { Input } from '@/components/ui/input';
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from '@/components/ui/select';
import { statusOptions } from '@/lib/transfer-options';

const directionOptions = [
  { value: 'all', label: 'All directions' },
  { value: 'incoming', label: 'Incoming' },
  { value: 'outgoing', label: 'Outgoing' },
];

export function TransferFilterForm({
  direction,
  status,
}: {
  direction: string;
  status: string;
}) {
  const [directionValue, setDirectionValue] = useState(direction);
  const [statusValue, setStatusValue] = useState(status);

  return (
    <form className="space-y-4">
      <input type="hidden" name="direction" value={directionValue} />
      <input type="hidden" name="status" value={statusValue} />
      <FieldGroup>
        <Field>
          <FieldLabel>Direction</FieldLabel>
          <Select value={directionValue} onValueChange={setDirectionValue}>
            <SelectTrigger className="w-full">
              <SelectValue />
            </SelectTrigger>
            <SelectContent>
              {directionOptions.map((option) => (
                <SelectItem key={option.value} value={option.value}>
                  {option.label}
                </SelectItem>
              ))}
            </SelectContent>
          </Select>
        </Field>
        <Field>
          <FieldLabel>Status</FieldLabel>
          <Select value={statusValue} onValueChange={setStatusValue}>
            <SelectTrigger className="w-full">
              <SelectValue />
            </SelectTrigger>
            <SelectContent>
              {statusOptions.map((option) => (
                <SelectItem key={option.value} value={option.value}>
                  {option.label}
                </SelectItem>
              ))}
            </SelectContent>
          </Select>
        </Field>
        <Field>
          <FieldLabel htmlFor="reference">Reference</FieldLabel>
          <Input
            id="reference"
            name="reference"
            placeholder="Add your own filter"
            disabled
          />
        </Field>
      </FieldGroup>
      <div className="flex gap-2">
        <Button type="submit" className="flex-1">
          <Search />
          Apply
        </Button>
        <Button variant="secondary" asChild>
          <Link href="/">Reset</Link>
        </Button>
      </div>
    </form>
  );
}
