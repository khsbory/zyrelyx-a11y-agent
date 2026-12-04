const form=document.querySelector('form');
const field=document.querySelector('input');
const message=document.querySelector('#feedback');
form.addEventListener('submit',event=>{
  event.preventDefault();
  if(!field.validity.valid){
    field.setAttribute('aria-invalid','true');
    field.setAttribute('aria-describedby',message.id);
    message.textContent='Enter a valid contact email.';
    field.focus();
    return;
  }
  field.removeAttribute('aria-invalid'); field.removeAttribute('aria-describedby'); message.textContent='';
  document.querySelector('#receipt').textContent='Contact request accepted in this synthetic fixture.';
});
