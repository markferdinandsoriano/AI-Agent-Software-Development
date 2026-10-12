import { render, screen } from '@testing-library/react';
import { describe, expect, it } from 'vitest';
import type { ActionState } from '@/lib/actions/state';
import { SelectField, StateTextField, TextField, TextareaField } from './field';

describe('TextField', () => {
  it('associates the label, hint and errors with the input', () => {
    render(<TextField name="email" label="Email" hint="We never share it." errors={['Enter a valid email address']} />);
    const input = screen.getByLabelText('Email');
    expect(input).toHaveAttribute('aria-invalid', 'true');
    expect(input).toHaveAccessibleDescription('We never share it. Enter a valid email address');
  });

  it('is not marked invalid without errors', () => {
    render(<TextField name="name" label="Name" />);
    expect(screen.getByLabelText('Name')).not.toHaveAttribute('aria-invalid');
  });

  it('keeps ids unique when two fields share a name', () => {
    render(
      <>
        <TextField name="email" label="First" errors={['bad']} />
        <TextField name="email" label="Second" />
      </>,
    );
    expect(screen.getByLabelText('First').id).not.toBe(screen.getByLabelText('Second').id);
    expect(screen.getByLabelText('First')).toHaveAccessibleDescription('bad');
    expect(screen.getByLabelText('Second')).not.toHaveAccessibleDescription();
  });

  it('does not let caller props override the aria wiring', () => {
    render(<TextField name="x" label="X" errors={['oops']} aria-invalid={false} aria-describedby="other" />);
    const input = screen.getByLabelText('X');
    expect(input).toHaveAttribute('aria-invalid', 'true');
    expect(input).toHaveAccessibleDescription('oops');
  });
});

describe('TextareaField and SelectField', () => {
  it('wire label, description and invalid state', () => {
    render(
      <>
        <TextareaField name="bio" label="Bio" hint="Short." errors={['Too long']} aria-describedby="other" />
        <SelectField name="role" label="Role" errors={['Pick one']} aria-invalid={false}>
          <option value="a">A</option>
        </SelectField>
      </>,
    );
    const bio = screen.getByLabelText('Bio');
    expect(bio).toHaveAttribute('aria-invalid', 'true');
    expect(bio).toHaveAccessibleDescription('Short. Too long');
    const role = screen.getByLabelText('Role');
    expect(role).toHaveAttribute('aria-invalid', 'true');
    expect(role).toHaveAccessibleDescription('Pick one');
  });
});

describe('StateTextField', () => {
  const state: ActionState = { status: 'error', message: 'm', fieldErrors: { email: ['Bad email'] }, values: { email: 'a@b', password: 'x' } };
  it('shows state errors and re-shows entered values but never passwords', () => {
    render(
      <>
        <StateTextField state={state} name="email" label="Email" />
        <StateTextField state={state} name="password" label="Password" type="password" />
      </>,
    );
    expect(screen.getByLabelText('Email')).toHaveValue('a@b');
    expect(screen.getByLabelText('Email')).toHaveAccessibleDescription('Bad email');
    expect(screen.getByLabelText('Password')).toHaveValue('');
  });
});

describe('describedBy (further static descriptions)', () => {
  it('is read after the hint and the error on selects, text fields and textareas', () => {
    render(
      <>
        <p id="extra">Read this too.</p>
        <SelectField name="model" label="Model" hint="Pick one." errors={['Choose a model']} describedBy="extra">
          <option value="a">A</option>
        </SelectField>
        <TextField name="name" label="Name" hint="Your name." describedBy="extra" />
        <TextareaField name="notes" label="Notes" describedBy="extra" />
      </>,
    );
    expect(screen.getByLabelText('Model')).toHaveAccessibleDescription('Pick one. Choose a model Read this too.');
    expect(screen.getByLabelText('Model')).not.toHaveAttribute('describedBy');
    expect(screen.getByLabelText('Name')).toHaveAccessibleDescription('Your name. Read this too.');
    expect(screen.getByLabelText('Notes')).toHaveAccessibleDescription('Read this too.');
  });
});
